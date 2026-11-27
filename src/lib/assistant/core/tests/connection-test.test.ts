import { describe, expect, it } from "vitest";
import { PROBE_TOOL, testConnection } from "../connection-test";
import type { Provider } from "../provider";
import { ProviderError, type ChatResult } from "../types";

const MODEL = "llama3";

function toolResult(name: string): ChatResult {
    return {
        message: {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "1", name, arguments: "{}" }]
        },
        finish: "tool_calls",
        usage: null
    };
}

function textResult(): ChatResult {
    return {
        message: { role: "assistant", content: "Ready." },
        finish: "stop",
        usage: null
    };
}

function fake(overrides: Partial<Provider>): Provider {
    return {
        listModels: async () => [MODEL],
        chat: async () => toolResult("report_ready"),
        ...overrides
    };
}

const signal = new AbortController().signal;

describe("testConnection", () => {
    it("reports network when fetch throws a TypeError", async () => {
        let chatCalls = 0;
        const provider = fake({
            listModels: async () => {
                throw new ProviderError("network", "Network error");
            },
            chat: async () => {
                chatCalls += 1;
                return toolResult("report_ready");
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: false,
            problem: "network",
            modelFound: null,
            toolsWork: null
        });
        expect(chatCalls).toBe(0);
    });

    it("reports unauthorized on 401 and 403", async () => {
        for (const status of [401, 403]) {
            const provider = fake({
                listModels: async () => {
                    throw new ProviderError("http", "Denied", status);
                }
            });
            expect(await testConnection(provider, MODEL, signal)).toEqual({
                reached: true,
                problem: "unauthorized",
                modelFound: null,
                toolsWork: null
            });
        }
    });

    it("reports a missing model", async () => {
        let chatCalls = 0;
        const provider = fake({
            listModels: async () => ["other"],
            chat: async () => {
                chatCalls += 1;
                return toolResult("report_ready");
            }
        });
        const report = await testConnection(provider, MODEL, signal);
        expect(report.modelFound).toBe(false);
        expect(report.reached).toBe(true);
        expect(chatCalls).toBe(1);
    });

    it("continues when /models returns 404", async () => {
        const provider = fake({
            listModels: async () => {
                throw new ProviderError("http", "Not found", 404);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: null,
            modelFound: null,
            toolsWork: true
        });
    });

    it("reports tools work when the probe tool is called", async () => {
        let seen: unknown = null;
        const provider = fake({
            chat: async (req) => {
                seen = req;
                return toolResult("report_ready");
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: null,
            modelFound: true,
            toolsWork: true
        });
        expect(seen).toMatchObject({
            messages: [{ role: "user", content: "Call the report_ready tool." }],
            tools: [PROBE_TOOL]
        });
        expect(PROBE_TOOL.name).toBe("report_ready");
        expect(PROBE_TOOL.parameters).toEqual({ type: "object", properties: {} });
    });

    it("reports noToolCall when the model answers with text", async () => {
        const provider = fake({ chat: async () => textResult() });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "noToolCall",
            modelFound: true,
            toolsWork: false
        });
    });

    it("reports server on a 5xx from the models list", async () => {
        const provider = fake({
            listModels: async () => {
                throw new ProviderError("http", "Down", 503);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "server",
            modelFound: null,
            toolsWork: null
        });
    });

    it("reports notFound when the chat step returns 404", async () => {
        const provider = fake({
            listModels: async () => ["other"],
            chat: async () => {
                throw new ProviderError("http", "No model", 404);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "notFound",
            modelFound: false,
            toolsWork: null
        });
    });

    it("matches a model with the latest tag", async () => {
        const provider = fake({ listModels: async () => ["llama3.1:latest"] });
        const report = await testConnection(provider, "llama3.1", signal);
        expect(report.modelFound).toBe(true);
    });

    it("matches a model with a case difference and spaces", async () => {
        const provider = fake({ listModels: async () => ["Llama3.1:Latest"] });
        const report = await testConnection(provider, " LLAMA3.1 ", signal);
        expect(report.modelFound).toBe(true);
    });

    it("does not match another tag", async () => {
        const provider = fake({ listModels: async () => ["llama3.1:70b"] });
        const report = await testConnection(provider, "llama3.1", signal);
        expect(report.modelFound).toBe(false);
    });

    it("keeps reached true when the chat step has a network error", async () => {
        const provider = fake({
            chat: async () => {
                throw new ProviderError("network", "Network error");
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "network",
            modelFound: true,
            toolsWork: null
        });
    });

    it("reports server for a chat 4xx when the model was found", async () => {
        const provider = fake({
            chat: async () => {
                throw new ProviderError("http", "Bad request", 400);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "server",
            modelFound: true,
            toolsWork: null
        });
    });

    it("reports notFound for a chat 4xx when the model was missing", async () => {
        const provider = fake({
            listModels: async () => ["other"],
            chat: async () => {
                throw new ProviderError("http", "Bad request", 400);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "notFound",
            modelFound: false,
            toolsWork: null
        });
    });

    it("keeps modelFound true when the chat step returns 404", async () => {
        const provider = fake({
            chat: async () => {
                throw new ProviderError("http", "Not found", 404);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "notFound",
            modelFound: true,
            toolsWork: null
        });
    });

    it("reports unauthorized when the chat step returns 401", async () => {
        const provider = fake({
            chat: async () => {
                throw new ProviderError("http", "Denied", 401);
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: "unauthorized",
            modelFound: true,
            toolsWork: null
        });
    });

    it("continues to the chat step after a parse error from /models", async () => {
        const provider = fake({
            listModels: async () => {
                throw new ProviderError("parse", "Bad JSON");
            }
        });
        expect(await testConnection(provider, MODEL, signal)).toEqual({
            reached: true,
            problem: null,
            modelFound: null,
            toolsWork: true
        });
    });

    it("rethrows an aborted error", async () => {
        const provider = fake({
            listModels: async () => {
                throw new ProviderError("aborted", "Aborted");
            }
        });
        await expect(testConnection(provider, MODEL, signal)).rejects.toMatchObject({
            kind: "aborted"
        });
    });
});
