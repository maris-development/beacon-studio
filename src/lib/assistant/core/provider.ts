import { isRecord } from "./json";
import { readSseData } from "./sse";
import {
    ProviderError,
    type ChatMessage,
    type ChatRequest,
    type ChatResult,
    type ProviderConfig,
    type ToolCall
} from "./chat-protocol";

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

/** Merge tool call deltas into the map. The key is the call index. */
export function mergeToolCallDeltas(acc: Map<number, ToolCall>, deltas: unknown[]): void {
    for (const delta of deltas) {
        if (!isRecord(delta)) {
            continue;
        }
        let fn: Record<string, unknown> | null = null;
        if (isRecord(delta.function)) {
            fn = delta.function;
        }
        let newId = "";
        if (typeof delta.id === "string") {
            newId = delta.id;
        }
        let newName = "";
        if (fn && typeof fn.name === "string") {
            newName = fn.name;
        }
        let index = 0;
        if (typeof delta.index === "number") {
            index = delta.index;
        } else if (acc.size > 0) {
            // Without an index, a delta continues the last call.
            index = Math.max(...acc.keys());
            const last = acc.get(index);
            const otherId =
                newId !== "" && last !== undefined && last.id !== "" && last.id !== newId;
            const otherName = newName !== "" && last !== undefined && last.name !== "";
            if (otherId || otherName) {
                index = acc.size;
            }
        }
        let call = acc.get(index);
        if (!call) {
            call = { id: "", name: "", arguments: "" };
            acc.set(index, call);
        }
        if (newId !== "") {
            call.id = newId;
        }
        if (!fn) {
            continue;
        }
        if (typeof fn.name === "string") {
            call.name += fn.name;
        }
        if (typeof fn.arguments === "string") {
            call.arguments += fn.arguments;
        } else if (isRecord(fn.arguments)) {
            call.arguments += JSON.stringify(fn.arguments);
        }
    }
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

function finishResult(content: string, calls: Map<number, ToolCall>): ChatResult {
    const message: ChatMessage = { role: "assistant", content };
    if (calls.size > 0) {
        message.toolCalls = [...calls.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([index, call]) => {
                if (call.id === "") {
                    return { ...call, id: `call_${index}` };
                }
                return call;
            });
    }
    return { message };
}

function firstChoice(json: unknown): unknown {
    if (isRecord(json) && Array.isArray(json.choices)) {
        return json.choices[0];
    }
    return undefined;
}

function errorTextOf(chunk: Record<string, unknown>): string | null {
    if (!("error" in chunk) || !chunk.error) {
        return null;
    }
    const error = chunk.error;
    if (isRecord(error) && typeof error.message === "string") {
        return error.message;
    }
    if (typeof error === "string") {
        return error;
    }
    return "The provider sent an error.";
}

export function createProvider(
    config: ProviderConfig,
    fetchFn: typeof fetch = (input, init) => fetch(input, init)
): Provider {
    let token: string | null = null;
    if (config.token && config.token.trim() !== "") {
        token = config.token.trim();
    }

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

    function toProviderError(error: unknown, signal: AbortSignal): ProviderError {
        if (error instanceof ProviderError) {
            return error;
        }
        if (signal.aborted || (isRecord(error) && error.name === "AbortError")) {
            return new ProviderError("aborted", "The request was stopped.");
        }
        let text = String(error);
        if (error instanceof Error) {
            text = error.message;
        }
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
            throw toProviderError(error, signal);
        }
        if (!response.ok) {
            let text = "";
            try {
                text = await response.text();
            } catch {
                text = "";
            }
            const detail = safe(text).slice(0, 500);
            let message = `HTTP ${response.status}`;
            if (detail !== "") {
                message += `: ${detail}`;
            }
            throw new ProviderError("http", message, response.status);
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
        const calls = new Map<number, ToolCall>();
        for await (const data of readSseData(body, req.signal)) {
            const chunk = parseJson(data);
            if (!isRecord(chunk)) {
                continue;
            }
            const errorText = errorTextOf(chunk);
            if (errorText !== null) {
                throw new ProviderError("http", safe(errorText).slice(0, 500));
            }
            const choice = firstChoice(chunk);
            if (!isRecord(choice)) {
                continue;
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
        return finishResult(content, calls);
    }

    function readWhole(json: unknown): ChatResult {
        const choice = firstChoice(json);
        if (!isRecord(choice) || !isRecord(choice.message)) {
            throw new ProviderError("parse", "The response has no message.");
        }
        const message = choice.message;
        const calls = new Map<number, ToolCall>();
        if (Array.isArray(message.tool_calls)) {
            const indexed = message.tool_calls.map((call: unknown, index: number) => {
                if (isRecord(call)) {
                    return { ...call, index };
                }
                return call;
            });
            mergeToolCallDeltas(calls, indexed);
        }
        let content = "";
        if (typeof message.content === "string") {
            content = message.content;
        }
        return finishResult(content, calls);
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
                throw toProviderError(error, req.signal);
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
                throw toProviderError(error, signal);
            }
            const ids: string[] = [];
            let data: unknown[] = [];
            if (isRecord(json) && Array.isArray(json.data)) {
                data = json.data;
            }
            for (const item of data) {
                if (isRecord(item) && typeof item.id === "string") {
                    ids.push(item.id);
                }
            }
            return ids;
        }
    };
}
