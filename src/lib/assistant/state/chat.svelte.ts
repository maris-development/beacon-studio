import { get } from "svelte/store";
import { BRAND } from "@/brand";
import { resolveLocale } from "@/i18n";
import { getSettings } from "@/stores/settings";
import { LOOP_LIMITS, runLoop, type LoopEnd, type LoopEvent } from "../core/loop";
import { MetadataCache } from "../core/metadata-cache";
import { createProvider, type Provider } from "../core/provider";
import {
    ProviderError,
    type ChatMessage,
    type ToolCall,
    type ToolDefinition,
    type ToolOutcome
} from "../core/chat-protocol";
import { answerLanguageOf, systemPrompt } from "../core/system-prompt";
import type { ApprovalRequest } from "../core/tool-contract";
import { runTool, toolDefinitions } from "../core/tool-runner";
import { toolsForPage } from "../core/tools/builder";
import { activePageId, studioBuilder, studioHost } from "../host/studio-host";
import type { AssistantMessageKey } from "../i18n";
import { assistantConfig } from "./config";
import { getToken, restoreToken } from "./key-store";

export type MessageState = "done" | "streaming" | "stopped" | "failed";
export type ChatError = { key: AssistantMessageKey } | { text: string };
export type ChatNotice = Exclude<LoopEnd, "done">;

export interface ToolRow {
    id: string;
    name: string;
    args: string;
    state: "running" | "done" | "failed";
    error: string | null;
    approval: { request: ApprovalRequest; state: "waiting" | "approved" | "denied" } | null;
}

export interface DisplayMessage {
    id: string;
    role: "user" | "assistant";
    text: string;
    state: MessageState;
    error: ChatError | null;
    tools: ToolRow[];
    notice: ChatNotice | null;
    noticeValues: { count: number } | null;
}

export interface Toolkit {
    definitions: ToolDefinition[];
    run(
        call: ToolCall,
        signal: AbortSignal,
        approve: (request: ApprovalRequest) => Promise<boolean>
    ): Promise<ToolOutcome>;
}

export interface ChatDeps {
    prepare(): Promise<void>;
    makeProvider(): Provider | null;
    systemPrompt(): string;
    toolkit(): Toolkit | null;
}

const MAX_ROW_ARGS = 200;
const NO_TOOLS: ToolOutcome = {
    ok: false,
    content: JSON.stringify({ error: "No tools are available." })
};

// The metadata tools take no signal yet, so a Stop must not wait for them.
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new ProviderError("aborted", "Request stopped."));
        if (signal.aborted) {
            onAbort();
            return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}

function errorOf(outcome: ToolOutcome): string | null {
    if (outcome.ok) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(outcome.content);
        if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
            return String((parsed as { error: unknown }).error);
        }
    } catch {
        // The content is plain text.
    }
    return outcome.content;
}

export class AssistantChat {
    messages = $state<DisplayMessage[]>([]);
    busy = $state(false);

    private readonly deps: ChatDeps;
    private controller: AbortController | null = null;
    private stopped = false;
    private counter = 0;
    private callCounter = 0;
    // The model transcript of earlier turns, with tool messages, without the system message.
    private transcript: ChatMessage[] = [];
    private generation = 0;
    // The pending answers, by tool row id.
    private waiters: Record<string, (approved: boolean) => void> = {};

    constructor(deps: ChatDeps) {
        this.deps = deps;
    }

    get waitingApproval(): boolean {
        return this.messages.some((message) =>
            message.tools.some((row) => row.approval?.state === "waiting")
        );
    }

    answerApproval(rowId: string, approved: boolean): void {
        const resolve = this.waiters[rowId];
        if (!resolve) {
            return;
        }
        delete this.waiters[rowId];
        for (const message of this.messages) {
            const row = message.tools.find((item) => item.id === rowId);
            if (row?.approval) {
                if (approved) {
                    row.approval.state = "approved";
                } else {
                    row.approval.state = "denied";
                }
            }
        }
        resolve(approved);
    }

    async send(text: string): Promise<void> {
        const trimmed = text.trim();
        if (this.busy || trimmed === "") {
            return;
        }
        this.messages.push(this.make("user", trimmed, "done"));
        this.messages.push(this.make("assistant", "", "streaming"));
        const reply = this.messages[this.messages.length - 1];

        const generation = this.generation;
        const controller = new AbortController();
        const userMessage: ChatMessage = { role: "user", content: trimmed };
        this.busy = true;
        // A Stop during prepare must reach this send.
        this.controller = controller;
        this.stopped = false;
        let toolkit: Toolkit | null = null;
        let stepText = "";
        try {
            try {
                await this.deps.prepare();
            } catch {
                // Without a restored token the provider goes without one.
            }
            if (controller.signal.aborted) {
                this.finishStopped(reply, userMessage, generation, "");
                return;
            }
            const provider = this.deps.makeProvider();
            if (!provider) {
                reply.state = "failed";
                reply.error = { key: "chat.noProvider" };
                return;
            }

            // The first list only serves the loop check for tool call text. Each model call asks again.
            toolkit = this.deps.toolkit();
            const firstTools = toolkit?.definitions ?? [];
            // The system message is a placeholder. Each model call replaces it.
            const messages: ChatMessage[] = [
                { role: "system", content: "" },
                ...this.transcript,
                userMessage
            ];
            const result = await runLoop(messages, {
                tools: firstTools,
                callModel: async (history, _onText, options) => {
                    let offered: ToolDefinition[] | undefined;
                    if (options.tools) {
                        // The page can change between steps, so the tools follow it.
                        toolkit = this.deps.toolkit();
                        if (toolkit && toolkit.definitions.length > 0) {
                            offered = toolkit.definitions;
                        }
                    }
                    const request: ChatMessage[] = [
                        { role: "system", content: this.deps.systemPrompt() },
                        ...history.slice(1)
                    ];
                    const step = await this.callModel(
                        provider,
                        request,
                        offered,
                        controller.signal,
                        reply
                    );
                    // The text before a tool call is a step note. The bubble shows only the answer.
                    if (options.tools && (step.message.toolCalls ?? []).length > 0) {
                        stepText = reply.text.trim() || stepText;
                        reply.text = "";
                    }
                    return step;
                },
                runTool: (call) => {
                    const current = toolkit;
                    if (!current) {
                        return Promise.resolve(NO_TOOLS);
                    }
                    const approve = (request: ApprovalRequest) =>
                        this.requestApproval(reply, call.id, request);
                    return untilAborted(
                        current.run(call, controller.signal, approve),
                        controller.signal
                    );
                },
                callId: () => {
                    this.callCounter += 1;
                    return `call_${this.callCounter}`;
                },
                onEvent: (event) => this.onEvent(reply, event)
            });
            if (this.stopped) {
                this.finishStopped(reply, userMessage, generation, stepText);
            } else {
                reply.text = reply.text.trim();
                reply.state = "done";
                if (result.end !== "done") {
                    reply.notice = result.end;
                    if (result.end === "modelLimit") {
                        reply.noticeValues = { count: LOOP_LIMITS.modelCalls };
                    } else if (result.end === "toolLimit") {
                        reply.noticeValues = { count: LOOP_LIMITS.toolCalls };
                    }
                }
                this.remember(generation, [userMessage, ...result.added]);
            }
        } catch (error) {
            this.endRunningRows(reply);
            if (this.stopped || (error instanceof ProviderError && error.kind === "aborted")) {
                this.finishStopped(reply, userMessage, generation, stepText);
            } else if (error instanceof ProviderError) {
                reply.state = "failed";
                if (error.kind === "network") {
                    reply.error = { key: "chat.networkError" };
                } else if (error.kind === "parse") {
                    reply.error = { key: "chat.badReply" };
                } else {
                    reply.error = { text: error.message };
                }
            } else {
                reply.state = "failed";
                reply.error = { key: "chat.failed" };
            }
        } finally {
            if (this.controller === controller) {
                this.controller = null;
            }
            this.busy = false;
        }
    }

    stop(): void {
        if (this.controller) {
            this.stopped = true;
            this.controller.abort();
        }
        for (const id of Object.keys(this.waiters)) {
            this.answerApproval(id, false);
        }
    }

    private requestApproval(
        reply: DisplayMessage,
        rowId: string,
        request: ApprovalRequest
    ): Promise<boolean> {
        const row = reply.tools.find((item) => item.id === rowId);
        if (!row || this.stopped || this.waiters[rowId]) {
            return Promise.resolve(false);
        }
        row.approval = { request, state: "waiting" };
        return new Promise((resolve) => {
            this.waiters[rowId] = resolve;
        });
    }

    clear(): void {
        this.generation += 1;
        this.stop();
        this.messages = [];
        this.transcript = [];
    }

    // A turn of a cleared chat must not reach the new chat.
    private remember(generation: number, added: ChatMessage[]): void {
        if (generation === this.generation) {
            this.transcript.push(...added);
        }
    }

    private async callModel(
        provider: Provider,
        history: ChatMessage[],
        tools: ToolDefinition[] | undefined,
        signal: AbortSignal,
        reply: DisplayMessage
    ) {
        let started = false;
        const append = (delta: string) => {
            // Some models start a reply with blank lines, for example after a hidden thinking part.
            if (!started) {
                delta = delta.trimStart();
                if (delta === "") {
                    return;
                }
                started = true;
            }
            reply.text += delta;
        };
        let streamed = false;
        const result = await provider.chat({
            messages: history,
            tools,
            signal,
            onText: (delta) => {
                streamed = true;
                append(delta);
            }
        });
        if (!streamed && result.message.content) {
            append(result.message.content.trimEnd());
        }
        return result;
    }

    private onEvent(reply: DisplayMessage, event: LoopEvent): void {
        if (event.type === "toolStart") {
            reply.tools.push({
                id: event.call.id,
                name: event.call.name,
                args: event.call.arguments.slice(0, MAX_ROW_ARGS),
                state: "running",
                error: null,
                approval: null
            });
        } else if (event.type === "toolEnd") {
            const row = reply.tools.find(
                (item) => item.id === event.id && item.state === "running"
            );
            if (!row) {
                return;
            }
            if (event.outcome.ok) {
                row.state = "done";
            } else {
                row.state = "failed";
                row.error = errorOf(event.outcome);
            }
        }
    }

    // A stopped turn keeps only its text, so the transcript never holds a tool call without a result.
    private finishStopped(
        reply: DisplayMessage,
        userMessage: ChatMessage,
        generation: number,
        stepText: string
    ): void {
        reply.state = "stopped";
        this.endRunningRows(reply);
        const text = reply.text.trim() || stepText;
        if (text !== "") {
            this.remember(generation, [userMessage, { role: "assistant", content: text }]);
        }
    }

    private endRunningRows(reply: DisplayMessage): void {
        for (const row of reply.tools) {
            if (row.state === "running") {
                row.state = "failed";
            }
        }
    }

    private make(role: DisplayMessage["role"], text: string, state: MessageState): DisplayMessage {
        this.counter += 1;
        return {
            id: `m${this.counter}`,
            role,
            text,
            state,
            error: null,
            tools: [],
            notice: null,
            noticeValues: null
        };
    }
}

function makeProvider(): Provider | null {
    const config = get(assistantConfig);
    const baseUrl = config.baseUrl.trim();
    const model = config.model.trim();
    if (baseUrl === "" || model === "") {
        return null;
    }
    return createProvider({ baseUrl, model, token: getToken(baseUrl), stream: config.stream });
}

function currentSystemPrompt(): string {
    const locale = resolveLocale(getSettings().language);
    const ownLanguage = get(assistantConfig).permissions.ownLanguage;
    return systemPrompt({
        appName: BRAND.name,
        answerLanguage: answerLanguageOf(ownLanguage, locale),
        node: studioHost.node(),
        page: activePageId()
    });
}

// One cache for each page load. It keys every entry by the node URL.
const metadataCache = new MetadataCache(studioHost);

// The tools follow the page, so each model call gets a new toolkit.
function makeToolkit(): Toolkit {
    const entries = toolsForPage(
        studioHost,
        studioBuilder,
        metadataCache,
        get(assistantConfig).permissions
    );
    return {
        definitions: toolDefinitions(entries),
        run: (call, signal, approve) =>
            runTool(entries, call, {
                permissions: get(assistantConfig).permissions,
                signal,
                approve
            })
    };
}

export const assistantChat = new AssistantChat({
    prepare: restoreToken,
    makeProvider,
    systemPrompt: currentSystemPrompt,
    toolkit: makeToolkit
});
