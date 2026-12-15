import ollamaTools from "./fixtures/ollama-tools.txt?raw";
import openaiText from "./fixtures/openai-text.txt?raw";
import openaiTools from "./fixtures/openai-tools.txt?raw";
import { describe, expect, it } from "vitest";
import { chatUrl, createProvider, mergeToolCallDeltas, modelsUrl, redact } from "../provider";
import { ProviderError, type ProviderConfig, type ToolCall } from "../chat-protocol";

function sseResponse(text: string): Response {
    const bytes = new TextEncoder().encode(text);
    const cut = Math.floor(bytes.length / 2) + 3;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(bytes.slice(0, cut));
            controller.enqueue(bytes.slice(cut));
            controller.close();
        }
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function jsonResponse(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" }
    });
}

interface Recorded {
    url: string;
    init: RequestInit;
}

function fakeFetch(respond: () => Response | Promise<Response>) {
    const calls: Recorded[] = [];
    const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return respond();
    }) as typeof fetch;
    return { fn, calls };
}

const baseConfig: ProviderConfig = {
    baseUrl: "http://localhost:11434/v1",
    model: "m1",
    token: null,
    stream: false
};

const userMessages = [{ role: "user" as const, content: "hi" }];

function plainReply() {
    return jsonResponse({
        choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 4, completion_tokens: 2 }
    });
}

describe("urls and redact", () => {
    it("builds the chat URL from a base URL with a trailing slash", () => {
        expect(chatUrl(" http://localhost:11434/v1/ ")).toBe(
            "http://localhost:11434/v1/chat/completions"
        );
        expect(modelsUrl("http://x/v1/")).toBe("http://x/v1/models");
    });

    it("replaces every occurrence of the token", () => {
        expect(redact("a sk-1 b sk-1", "sk-1")).toBe("a *** b ***");
        expect(redact("a", null)).toBe("a");
    });
});

describe("createProvider chat", () => {
    it("sends no Authorization header without a token", async () => {
        const { fn, calls } = fakeFetch(plainReply);
        await createProvider(baseConfig, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        const headers = calls[0].init.headers as Record<string, string>;
        expect(headers.Authorization).toBeUndefined();
        expect(headers["Content-Type"]).toBe("application/json");
    });

    it("sends the bearer token and redirect error", async () => {
        const { fn, calls } = fakeFetch(plainReply);
        await createProvider({ ...baseConfig, token: "sk-secret" }, fn).chat({
            messages: [
                { role: "user", content: "hi" },
                {
                    role: "assistant",
                    content: "",
                    toolCalls: [{ id: "c1", name: "run", arguments: "{}" }]
                },
                { role: "tool", content: "ok", toolCallId: "c1" }
            ],
            tools: [{ name: "run", description: "d", parameters: { type: "object" } }],
            signal: new AbortController().signal
        });
        const init = calls[0].init;
        expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-secret");
        expect(init.redirect).toBe("error");
        expect(calls[0].url).toBe("http://localhost:11434/v1/chat/completions");
        const body = JSON.parse(String(init.body));
        expect(body.model).toBe("m1");
        expect(body.stream).toBe(false);
        expect(body.tool_choice).toBeUndefined();
        expect(body.tools).toEqual([
            {
                type: "function",
                function: { name: "run", description: "d", parameters: { type: "object" } }
            }
        ]);
        expect(body.messages[1].tool_calls).toEqual([
            { id: "c1", type: "function", function: { name: "run", arguments: "{}" } }
        ]);
        expect(body.messages[2]).toEqual({ role: "tool", content: "ok", tool_call_id: "c1" });
    });

    it("omits tools when the list is empty", async () => {
        const { fn, calls } = fakeFetch(plainReply);
        await createProvider(baseConfig, fn).chat({
            messages: userMessages,
            tools: [],
            signal: new AbortController().signal
        });
        expect("tools" in JSON.parse(String(calls[0].init.body))).toBe(false);
    });

    it("returns plain text from a non-stream response", async () => {
        const { fn } = fakeFetch(plainReply);
        const result = await createProvider(baseConfig, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        expect(result.message).toEqual({ role: "assistant", content: "Hello" });
    });

    it("streams text deltas to onText and returns the full text", async () => {
        const { fn, calls } = fakeFetch(() => sseResponse(openaiText));
        const deltas: string[] = [];
        const result = await createProvider({ ...baseConfig, stream: true }, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal,
            onText: (d) => deltas.push(d)
        });
        expect(JSON.parse(String(calls[0].init.body)).stream).toBe(true);
        expect(deltas.join("")).toBe("Hello world");
        expect(result.message.content).toBe("Hello world");
    });

    it("returns tool calls from an OpenAI stream", async () => {
        const { fn } = fakeFetch(() => sseResponse(openaiTools));
        const result = await createProvider({ ...baseConfig, stream: true }, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        expect(result.message.toolCalls).toEqual([
            { id: "call_1", name: "run_query", arguments: '{"sql":"select 1"}' },
            { id: "call_2", name: "peek", arguments: "{}" }
        ]);
    });

    it("returns tool calls from an Ollama stream with stop finish", async () => {
        const { fn } = fakeFetch(() => sseResponse(ollamaTools));
        const result = await createProvider({ ...baseConfig, stream: true }, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        expect(result.message.toolCalls).toHaveLength(1);
        expect(result.message.toolCalls?.[0].name).toBe("run_query");
        expect(result.message.toolCalls?.[0].arguments).toBe('{"sql":"select 1"}');
        expect(result.message.toolCalls?.[0].id).not.toBe("");
    });

    it("keeps two calls of a non-stream response apart", async () => {
        const { fn } = fakeFetch(() =>
            jsonResponse({
                choices: [
                    {
                        message: {
                            role: "assistant",
                            content: null,
                            tool_calls: [
                                {
                                    id: "c1",
                                    type: "function",
                                    function: { name: "run_query", arguments: '{"a":1}' }
                                },
                                {
                                    id: "c2",
                                    type: "function",
                                    function: { name: "peek", arguments: { b: 2 } }
                                }
                            ]
                        },
                        finish_reason: "tool_calls"
                    }
                ]
            })
        );
        const result = await createProvider(baseConfig, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        expect(result.message.toolCalls).toEqual([
            { id: "c1", name: "run_query", arguments: '{"a":1}' },
            { id: "c2", name: "peek", arguments: '{"b":2}' }
        ]);
    });

    it("returns the tool calls when the finish is length", async () => {
        const { fn } = fakeFetch(() =>
            jsonResponse({
                choices: [
                    {
                        message: {
                            role: "assistant",
                            content: "",
                            tool_calls: [{ id: "c1", function: { name: "run", arguments: "{}" } }]
                        },
                        finish_reason: "length"
                    }
                ]
            })
        );
        const result = await createProvider(baseConfig, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        expect(result.message.toolCalls).toHaveLength(1);
    });

    it("throws http on an error event in a stream", async () => {
        const { fn } = fakeFetch(() =>
            sseResponse('data: {"error":{"message":"quota for sk-secret gone"}}\n\n')
        );
        const error = (await createProvider({ ...baseConfig, token: "sk-secret", stream: true }, fn)
            .chat({ messages: userMessages, signal: new AbortController().signal })
            .catch((e: unknown) => e)) as ProviderError;
        expect(error).toBeInstanceOf(ProviderError);
        expect(error.kind).toBe("http");
        expect(error.status).toBeNull();
        expect(error.message).toContain("***");
        expect(error.message).not.toContain("sk-secret");
    });

    it("sends no Authorization header for a blank token", async () => {
        const { fn, calls } = fakeFetch(plainReply);
        await createProvider({ ...baseConfig, token: "   " }, fn).chat({
            messages: userMessages,
            signal: new AbortController().signal
        });
        const headers = calls[0].init.headers as Record<string, string>;
        expect(headers.Authorization).toBeUndefined();
    });

    it("redacts the token in an HTTP error body", async () => {
        const { fn } = fakeFetch(() => new Response("bad key sk-secret here", { status: 401 }));
        const error = await createProvider({ ...baseConfig, token: "sk-secret" }, fn)
            .chat({ messages: userMessages, signal: new AbortController().signal })
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ProviderError);
        const failure = error as ProviderError;
        expect(failure.kind).toBe("http");
        expect(failure.status).toBe(401);
        expect(failure.message).toContain("***");
        expect(failure.message).not.toContain("sk-secret");
    });

    it("throws parse on invalid JSON in a body", async () => {
        const { fn } = fakeFetch(() => new Response("not json", { status: 200 }));
        const error = (await createProvider(baseConfig, fn)
            .chat({ messages: userMessages, signal: new AbortController().signal })
            .catch((e: unknown) => e)) as ProviderError;
        expect(error.kind).toBe("parse");
    });

    it("throws network on a fetch TypeError", async () => {
        const { fn } = fakeFetch(() => {
            throw new TypeError("Failed to fetch sk-secret");
        });
        const error = (await createProvider({ ...baseConfig, token: "sk-secret" }, fn)
            .chat({ messages: userMessages, signal: new AbortController().signal })
            .catch((e: unknown) => e)) as ProviderError;
        expect(error.kind).toBe("network");
        expect(error.message).not.toContain("sk-secret");
    });

    it("throws aborted when the signal aborts", async () => {
        const controller = new AbortController();
        const { fn } = fakeFetch(() => {
            controller.abort();
            throw new DOMException("aborted", "AbortError");
        });
        const error = (await createProvider(baseConfig, fn)
            .chat({ messages: userMessages, signal: controller.signal })
            .catch((e: unknown) => e)) as ProviderError;
        expect(error.kind).toBe("aborted");
    });
});

describe("createProvider listModels", () => {
    it("lists model ids from /models", async () => {
        const { fn, calls } = fakeFetch(() => jsonResponse({ data: [{ id: "a" }, { id: "b" }] }));
        const ids = await createProvider(baseConfig, fn).listModels(new AbortController().signal);
        expect(ids).toEqual(["a", "b"]);
        expect(calls[0].url).toBe("http://localhost:11434/v1/models");
        expect(calls[0].init.redirect).toBe("error");
    });
});

describe("mergeToolCallDeltas", () => {
    it("merges tool call fragments by index", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [
            { index: 0, id: "c1", function: { name: "run", arguments: '{"a"' } }
        ]);
        mergeToolCallDeltas(acc, [{ index: 0, function: { arguments: ":1}" } }]);
        mergeToolCallDeltas(acc, [
            { index: 1, id: "c2", function: { name: "peek", arguments: "{}" } }
        ]);
        expect([...acc.values()]).toEqual([
            { id: "c1", name: "run", arguments: '{"a":1}' },
            { id: "c2", name: "peek", arguments: "{}" }
        ]);
    });

    it("accepts a whole tool call in one chunk", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [
            {
                index: 0,
                id: "c1",
                type: "function",
                function: { name: "run", arguments: { sql: "x" } }
            }
        ]);
        expect(acc.get(0)).toEqual({ id: "c1", name: "run", arguments: '{"sql":"x"}' });
    });

    it("starts a new call when a delta without index brings a new id", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [{ id: "c1", function: { name: "run", arguments: "{}" } }]);
        mergeToolCallDeltas(acc, [{ id: "c2", function: { name: "peek", arguments: "{}" } }]);
        mergeToolCallDeltas(acc, [{ function: { name: "third", arguments: "{}" } }]);
        expect([...acc.values()]).toEqual([
            { id: "c1", name: "run", arguments: "{}" },
            { id: "c2", name: "peek", arguments: "{}" },
            { id: "", name: "third", arguments: "{}" }
        ]);
    });

    it("treats a missing index as 0", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [{ function: { name: "run", arguments: "{" } }]);
        mergeToolCallDeltas(acc, [{ function: { arguments: "}" } }]);
        expect([...acc.keys()]).toEqual([0]);
        expect(acc.get(0)?.arguments).toBe("{}");
    });
});
