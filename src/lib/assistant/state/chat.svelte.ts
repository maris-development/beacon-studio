import { get } from "svelte/store";
import { BRAND } from "@/brand";
import { resolveLocale } from "@/i18n";
import { getSettings } from "@/stores/settings";
import { firstLine } from "@/utils";
import { runWithTarget, type TargetState } from "../core/chat-target";
import type { BuilderHost, HostNode } from "../core/host-api";
import { ASSISTANT_VERSION } from "../core/version";
import { LOOP_LIMITS, runLoop, type LoopEnd, type LoopEvent } from "../core/loop";
import { MetadataCache } from "../core/metadata-cache";
import type { Provider } from "../core/provider";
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
import { toolsForPage } from "../core/tools/index";
import { activePageId, studioBuilder, studioHost } from "../host/studio-host";
import type { AssistantMessageKey } from "../i18n";
import {
    load as loadChat,
    readTabEntry,
    save as saveChat,
    writeTabEntry,
    type ChatRecord,
    type TabEntry
} from "./chat-history";
import { assistantConfig, providerFromConfig } from "./provider-config";
import { restoreToken } from "./token-vault";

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
    builder: BuilderHost;
    /** The node at the first send. */
    node(): HostNode | null;
    /** False: the store skipped the save. */
    save(record: ChatRecord, options: { create: boolean }): Promise<boolean>;
    writeTab(entry: TabEntry | null): void;
}

export type ReadOnly = { reason: "version" | "archived" } | null;

// The highest number after the prefix in the ids, or 0.
function highestId(ids: string[], prefix: string): number {
    let highest = 0;
    for (const id of ids) {
        if (id.startsWith(prefix)) {
            const value = Number(id.slice(prefix.length));
            if (Number.isInteger(value) && value > highest) {
                highest = value;
            }
        }
    }
    return highest;
}

// A reload ends a turn as the Stop button does.
function repaired(messages: DisplayMessage[]): DisplayMessage[] {
    return messages.map((message) => {
        let state = message.state;
        if (state === "streaming") {
            state = "stopped";
        }
        const tools = message.tools.map((row) => {
            let rowState = row.state;
            if (rowState === "running") {
                rowState = "failed";
            }
            let approval = row.approval;
            if (approval?.state === "waiting") {
                approval = { ...approval, state: "denied" };
            }
            return { ...row, state: rowState, approval };
        });
        return { ...message, state, tools };
    });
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
    /** The id of the stored record. A new chat gets one at its first send. */
    chatId = $state<string | null>(null);
    readOnly = $state<ReadOnly>(null);
    /** The chat came from the store, and this tab sent no message yet. */
    continued = $state(false);

    private readonly deps: ChatDeps;
    private createdAt = 0;
    private startNode: HostNode | null = null;
    private archived = false;
    private assistantVersion = ASSISTANT_VERSION;
    private readonly targetState: TargetState = { target: null, pending: false };
    // One object per chat, so a queued save of the last chat never marks the next one.
    // stored: the store holds the record. A later save that finds none means another tab deleted it.
    private persistence = { stored: false, gone: false };
    // One save at a time, so a save never overtakes the first save of a chat.
    private saving: Promise<void> = Promise.resolve();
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
        this.persist();
    }

    /** Resolves when every save so far is done. */
    whenSaved(): Promise<void> {
        return this.saving;
    }

    /** The chat as a stored record. Null for an empty chat. */
    toRecord(): ChatRecord | null {
        const first = this.messages.find((message) => message.role === "user");
        if (!this.chatId || !first) {
            return null;
        }
        const now = Date.now();
        return {
            format: 1,
            id: this.chatId,
            assistantVersion: this.assistantVersion,
            title: firstLine(first.text, 80),
            node: this.startNode,
            createdAt: this.createdAt,
            updatedAt: now,
            listedAt: now,
            archived: this.archived,
            target: this.targetState.target,
            // IndexedDB cannot store a reactive proxy.
            messages: $state.snapshot(this.messages) as DisplayMessage[],
            transcript: structuredClone(this.transcript)
        };
    }

    /** Loads a stored chat. A continued chat goes back to its block at the first block tool. */
    open(record: ChatRecord, options: { continued: boolean; targetPending?: boolean }): void {
        // The open chat is newer than its record, and may run a turn.
        if (record.id === this.chatId) {
            return;
        }
        this.clear();
        this.chatId = record.id;
        this.createdAt = record.createdAt;
        this.startNode = record.node;
        this.archived = record.archived;
        this.assistantVersion = record.assistantVersion;
        this.messages = repaired(record.messages);
        this.transcript = structuredClone(record.transcript);
        this.counter = highestId(
            this.messages.map((message) => message.id),
            "m"
        );
        const callIds = this.transcript.flatMap((item) =>
            (item.toolCalls ?? []).map((call) => call.id)
        );
        const rowIds = this.messages.flatMap((message) => message.tools.map((row) => row.id));
        this.callCounter = highestId([...callIds, ...rowIds], "call_");
        this.targetState.target = record.target;
        this.targetState.pending =
            options.targetPending ?? (options.continued && record.target !== null);
        this.continued = options.continued;
        this.persistence = { stored: true, gone: false };
        this.updateReadOnly();
        this.writeTab();
    }

    /** Follows an archive or a restore of the open chat. */
    markArchived(archived: boolean): void {
        this.archived = archived;
        this.updateReadOnly();
    }

    private updateReadOnly(): void {
        if (this.assistantVersion !== ASSISTANT_VERSION) {
            this.readOnly = { reason: "version" };
        } else if (this.archived) {
            this.readOnly = { reason: "archived" };
        } else {
            this.readOnly = null;
        }
    }

    private writeTab(): void {
        if (!this.chatId) {
            return;
        }
        this.deps.writeTab({
            id: this.chatId,
            continued: this.continued,
            targetPending: this.targetState.pending
        });
    }

    // Fire and forget: a failed save never stops the chat.
    private persist(): void {
        const record = this.toRecord();
        const persistence = this.persistence;
        if (!record || persistence.gone || this.readOnly) {
            return;
        }
        this.writeTab();
        this.saving = this.saving.then(async () => {
            try {
                const create = !persistence.stored;
                const written = await this.deps.save(record, { create });
                if (written) {
                    persistence.stored = true;
                } else if (!create) {
                    persistence.gone = true;
                }
            } catch {
                // The chat goes on in memory.
            }
        });
    }

    async send(text: string): Promise<void> {
        const trimmed = text.trim();
        if (this.busy || trimmed === "" || this.readOnly) {
            return;
        }
        if (!this.chatId) {
            this.chatId = crypto.randomUUID();
            this.createdAt = Date.now();
            this.startNode = this.deps.node();
        }
        this.continued = false;
        this.messages.push(this.make("user", trimmed, "done"));
        this.messages.push(this.make("assistant", "", "streaming"));
        const reply = this.messages[this.messages.length - 1];
        this.persist();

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
            const messages: ChatMessage[] = [...this.transcript, userMessage];
            const result = await runLoop(messages, {
                toolNames: firstTools.map((tool) => tool.name),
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
                        ...history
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
                    return runWithTarget(
                        call,
                        () =>
                            untilAborted(
                                current.run(call, controller.signal, approve),
                                controller.signal
                            ),
                        this.deps.builder,
                        this.targetState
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
            // A cleared or opened chat must not get the end of this turn.
            if (generation === this.generation) {
                this.persist();
            }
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
        this.chatId = null;
        this.readOnly = null;
        this.continued = false;
        this.archived = false;
        this.assistantVersion = ASSISTANT_VERSION;
        this.startNode = null;
        this.targetState.target = null;
        this.targetState.pending = false;
        this.persistence = { stored: false, gone: false };
        this.deps.writeTab(null);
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
    if (config.baseUrl.trim() === "" || config.model.trim() === "") {
        return null;
    }
    return providerFromConfig(config);
}

function currentSystemPrompt(): string {
    const locale = resolveLocale(getSettings().language);
    const permissions = get(assistantConfig).permissions;
    const ownLanguage = permissions.ownLanguage;
    return systemPrompt({
        sqlAllowed: permissions.sql,
        appName: BRAND.name,
        answerLanguage: answerLanguageOf(ownLanguage, locale),
        node: studioHost.node(),
        page: activePageId(),
        block: studioBuilder.block()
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
    toolkit: makeToolkit,
    builder: studioBuilder,
    node: () => studioHost.node(),
    save: saveChat,
    writeTab: writeTabEntry
});

/** After a reload, opens the chat of this tab again. */
export async function restoreTabChat(): Promise<void> {
    const entry = readTabEntry();
    if (!entry || assistantChat.chatId) {
        return;
    }
    const record = await loadChat(entry.id);
    if (!record) {
        writeTabEntry(null);
        return;
    }
    assistantChat.open(record, { continued: entry.continued, targetPending: entry.targetPending });
}
