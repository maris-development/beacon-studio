import { mergeToolCallDeltas, readSseData } from "./sse";
import {
    ProviderError,
    type ChatMessage,
    type ChatRequest,
    type ChatResult,
    type FinishReason,
    type ProviderConfig,
    type ToolCall
} from "./types";

export interface Provider {
    chat(req: ChatRequest): Promise<ChatResult>;
    listModels(signal: AbortSignal): Promise<string[]>;
}

function joinUrl(baseUrl: string, path: string): string {
    return `${baseUrl.trim().replace(/\/+$/, "")}${path}`;
}

/** Give the chat completions URL of a base URL. */
export function chatUrl(baseUrl: string): string {
    return joinUrl(baseUrl, "/chat/completions");
}

/** Give the models URL of a base URL. */
export function modelsUrl(baseUrl: string): string {
    return joinUrl(baseUrl, "/models");
}

/** Replace every occurrence of the token with "***". */
export function redact(text: string, token: string | null): string {
    if (!token) {
        return text;
    }
    return text.split(token).join("***");
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function finishOf(reason: unknown): FinishReason {
    if (reason === "stop" || reason === "tool_calls" || reason === "length") {
        return reason;
    }
    return "other";
}

function usageOf(value: unknown): ChatResult["usage"] {
    if (!isRecord(value)) {
        return null;
    }
    if (typeof value.prompt_tokens !== "number" || typeof value.completion_tokens !== "number") {
        return null;
    }
    return { prompt: value.prompt_tokens, completion: value.completion_tokens };
}

function wireMessage(message: ChatMessage): Record<string, unknown> {
    const out: Record<string, unknown> = { role: message.role, content: message.content };
    if (message.toolCalls && message.toolCalls.length > 0) {
        out.tool_calls = message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.arguments }
        }));
    }
    if (message.toolCallId !== undefined) {
        out.tool_call_id = message.toolCallId;
    }
    return out;
}

function finishResult(
    content: string,
    calls: Map<number, ToolCall>,
    reason: unknown,
    usage: ChatResult["usage"]
): ChatResult {
    const message: ChatMessage = { role: "assistant", content };
    let finish = finishOf(reason);
    if (calls.size > 0) {
        message.toolCalls = [...calls.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([index, call]) => {
                if (call.id === "") {
                    return { ...call, id: `call_${index}` };
                }
                return call;
            });
        finish = "tool_calls";
    }
    return { message, finish, usage };
}

export function createProvider(
    config: ProviderConfig,
    fetchFn: typeof fetch = (input, init) => fetch(input, init)
): Provider {
    const token = config.token && config.token !== "" ? config.token : null;

    function safe(text: string): string {
        return redact(text, token);
    }

    function headers(json: boolean): Record<string, string> {
        const out: Record<string, string> = {};
        if (json) {
            out["Content-Type"] = "application/json";
        }
        if (token) {
            out.Authorization = `Bearer ${token}`;
        }
        return out;
    }

    function failure(error: unknown, signal: AbortSignal): ProviderError {
        if (error instanceof ProviderError) {
            return error;
        }
        const name = isRecord(error) ? error.name : undefined;
        if (signal.aborted || name === "AbortError") {
            return new ProviderError("aborted", "The request was stopped.");
        }
        const text = error instanceof Error ? error.message : String(error);
        if (error instanceof TypeError) {
            return new ProviderError("network", safe(text));
        }
        return new ProviderError("parse", safe(text));
    }

    async function send(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
        let response: Response;
        try {
            response = await fetchFn(url, { ...init, redirect: "error", signal });
        } catch (error) {
            throw failure(error, signal);
        }
        if (!response.ok) {
            let text = "";
            try {
                text = await response.text();
            } catch {
                text = "";
            }
            const detail = safe(text).slice(0, 500);
            throw new ProviderError(
                "http",
                `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
                response.status
            );
        }
        return response;
    }

    function parseJson(text: string): unknown {
        try {
            return JSON.parse(text);
        } catch {
            throw new ProviderError("parse", "The response is not valid JSON.");
        }
    }

    async function readStream(
        body: ReadableStream<Uint8Array>,
        req: ChatRequest
    ): Promise<ChatResult> {
        let content = "";
        let reason: unknown = null;
        let usage: ChatResult["usage"] = null;
        const calls = new Map<number, ToolCall>();
        for await (const data of readSseData(body, req.signal)) {
            const chunk = parseJson(data);
            if (!isRecord(chunk)) {
                continue;
            }
            const parsedUsage = usageOf(chunk.usage);
            if (parsedUsage) {
                usage = parsedUsage;
            }
            const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
            if (!isRecord(choice)) {
                continue;
            }
            if (choice.finish_reason) {
                reason = choice.finish_reason;
            }
            const delta = choice.delta;
            if (!isRecord(delta)) {
                continue;
            }
            if (typeof delta.content === "string" && delta.content !== "") {
                content += delta.content;
                req.onText?.(delta.content);
            }
            if (Array.isArray(delta.tool_calls)) {
                mergeToolCallDeltas(calls, delta.tool_calls);
            }
        }
        if (req.signal.aborted) {
            throw new ProviderError("aborted", "The request was stopped.");
        }
        return finishResult(content, calls, reason, usage);
    }

    function readWhole(json: unknown): ChatResult {
        const choice = isRecord(json) && Array.isArray(json.choices) ? json.choices[0] : undefined;
        if (!isRecord(choice) || !isRecord(choice.message)) {
            throw new ProviderError("parse", "The response has no message.");
        }
        const message = choice.message;
        const calls = new Map<number, ToolCall>();
        if (Array.isArray(message.tool_calls)) {
            mergeToolCallDeltas(calls, message.tool_calls);
        }
        let content = "";
        if (typeof message.content === "string") {
            content = message.content;
        }
        const usage = isRecord(json) ? usageOf(json.usage) : null;
        return finishResult(content, calls, choice.finish_reason, usage);
    }

    return {
        async chat(req) {
            const payload: Record<string, unknown> = {
                model: config.model,
                messages: req.messages.map(wireMessage),
                stream: config.stream
            };
            if (req.tools && req.tools.length > 0) {
                payload.tools = req.tools.map((tool) => ({
                    type: "function",
                    function: {
                        name: tool.name,
                        description: tool.description,
                        parameters: tool.parameters
                    }
                }));
            }
            const response = await send(
                chatUrl(config.baseUrl),
                { method: "POST", headers: headers(true), body: JSON.stringify(payload) },
                req.signal
            );
            try {
                if (config.stream && response.body) {
                    return await readStream(response.body, req);
                }
                return readWhole(parseJson(await response.text()));
            } catch (error) {
                throw failure(error, req.signal);
            }
        },

        async listModels(signal) {
            const response = await send(
                modelsUrl(config.baseUrl),
                { method: "GET", headers: headers(false) },
                signal
            );
            let json: unknown;
            try {
                json = parseJson(await response.text());
            } catch (error) {
                throw failure(error, signal);
            }
            const data = isRecord(json) && Array.isArray(json.data) ? json.data : [];
            const ids: string[] = [];
            for (const item of data) {
                if (isRecord(item) && typeof item.id === "string") {
                    ids.push(item.id);
                }
            }
            return ids;
        }
    };
}
