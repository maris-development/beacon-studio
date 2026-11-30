import { get } from "svelte/store";
import { BRAND } from "@/brand";
import { resolveLocale } from "@/i18n";
import { getSettings } from "@/stores/settings";
import { createProvider, type Provider } from "../core/provider";
import { answerLanguageOf, systemPrompt } from "../core/system-prompt";
import { ProviderError, type ChatMessage } from "../core/types";
import type { AssistantMessageKey } from "../i18n";
import { assistantConfig } from "./config";
import { getToken } from "./key-store";

export type MessageState = "done" | "streaming" | "stopped" | "failed";
export type ChatError = { key: AssistantMessageKey } | { text: string };

export interface DisplayMessage {
    id: string;
    role: "user" | "assistant";
    text: string;
    state: MessageState;
    error: ChatError | null;
}

export interface ChatDeps {
    makeProvider(): Provider | null;
    systemPrompt(): string;
}

export class AssistantChat {
    messages = $state<DisplayMessage[]>([]);
    busy = $state(false);

    private readonly deps: ChatDeps;
    private controller: AbortController | null = null;
    private stopped = false;
    private counter = 0;

    constructor(deps: ChatDeps) {
        this.deps = deps;
    }

    async send(text: string): Promise<void> {
        const trimmed = text.trim();
        if (this.busy || trimmed === "") {
            return;
        }
        const history = this.history();
        this.messages.push(this.make("user", trimmed, "done"));
        this.messages.push(this.make("assistant", "", "streaming"));
        const reply = this.messages[this.messages.length - 1];

        const provider = this.deps.makeProvider();
        if (!provider) {
            reply.state = "failed";
            reply.error = { key: "chat.noProvider" };
            return;
        }

        const controller = new AbortController();
        this.controller = controller;
        this.stopped = false;
        this.busy = true;
        const messages: ChatMessage[] = [
            { role: "system", content: this.deps.systemPrompt() },
            ...history,
            { role: "user", content: trimmed }
        ];
        try {
            const result = await provider.chat({
                messages,
                signal: controller.signal,
                onText: (delta) => {
                    // Some models start a reply with blank lines, for example after a hidden thinking part.
                    if (reply.text === "") {
                        reply.text = delta.trimStart();
                    } else {
                        reply.text += delta;
                    }
                }
            });
            if (this.stopped) {
                reply.state = "stopped";
            } else {
                reply.text = (result.message.content || reply.text).trim();
                reply.state = "done";
            }
        } catch (error) {
            if (this.stopped || (error instanceof ProviderError && error.kind === "aborted")) {
                reply.state = "stopped";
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
    }

    clear(): void {
        this.stop();
        this.messages = [];
    }

    private history(): ChatMessage[] {
        const result: ChatMessage[] = [];
        // Messages come in question and reply pairs. A pair without a usable reply is dropped.
        for (let index = 0; index + 1 < this.messages.length; index += 2) {
            const question = this.messages[index];
            const reply = this.messages[index + 1];
            if (reply.state === "failed" || reply.text === "") {
                continue;
            }
            result.push({ role: "user", content: question.text });
            result.push({ role: "assistant", content: reply.text });
        }
        return result;
    }

    private make(role: DisplayMessage["role"], text: string, state: MessageState): DisplayMessage {
        this.counter += 1;
        return { id: `m${this.counter}`, role, text, state, error: null };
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
        answerLanguage: answerLanguageOf(ownLanguage, locale)
    });
}

export const assistantChat = new AssistantChat({
    makeProvider,
    systemPrompt: currentSystemPrompt
});
