import { describe, expect, it } from "vitest";
import { AssistantChat } from "../chat.svelte";
import { ProviderError, type ChatRequest, type ChatResult } from "../../core/types";
import type { Provider } from "../../core/provider";

type Handler = (req: ChatRequest) => Promise<ChatResult>;

function done(text: string): ChatResult {
    return { message: { role: "assistant", content: text }, finish: "stop", usage: null };
}

function fakeProvider(handler: Handler, requests: ChatRequest[] = []): Provider {
    return {
        chat: (req) => {
            requests.push({ ...req, messages: [...req.messages] });
            return handler(req);
        },
        listModels: async () => []
    };
}

function makeChat(provider: Provider | null) {
    return new AssistantChat({ makeProvider: () => provider, systemPrompt: () => "SYS" });
}

function waitAbort(req: ChatRequest): Promise<ChatResult> {
    return new Promise((_, reject) => {
        req.signal.addEventListener("abort", () =>
            reject(new ProviderError("aborted", "Request stopped."))
        );
    });
}

describe("AssistantChat", () => {
    it("sends the system prompt and the history", async () => {
        const requests: ChatRequest[] = [];
        const chat = makeChat(fakeProvider(async () => done("a1"), requests));
        await chat.send("q1");
        await chat.send("q2");
        expect(requests[1].messages).toEqual([
            { role: "system", content: "SYS" },
            { role: "user", content: "q1" },
            { role: "assistant", content: "a1" },
            { role: "user", content: "q2" }
        ]);
    });

    it("streams text into the last message", async () => {
        let seen = "";
        const chat: AssistantChat = makeChat(
            fakeProvider(async (req) => {
                req.onText?.("Hel");
                seen = chat.messages[1].text;
                req.onText?.("lo");
                return done("");
            })
        );
        await chat.send("hi");
        expect(seen).toBe("Hel");
        expect(chat.messages[1].text).toBe("Hello");
        expect(chat.messages[1].state).toBe("done");
        expect(chat.busy).toBe(false);
    });

    it("drops leading blank lines of a streamed reply", async () => {
        let seen = "";
        const chat: AssistantChat = makeChat(
            fakeProvider(async (req) => {
                req.onText?.("\n");
                req.onText?.("\n");
                req.onText?.("Hi\n\nthere");
                seen = chat.messages[1].text;
                return done("\n\nHi\n\nthere\n");
            })
        );
        await chat.send("q");
        expect(seen).toBe("Hi\n\nthere");
        expect(chat.messages[1].text).toBe("Hi\n\nthere");
    });

    it("keeps partial text when the user stops", async () => {
        const chat = makeChat(
            fakeProvider((req) => {
                req.onText?.("part");
                return waitAbort(req);
            })
        );
        const pending = chat.send("hi");
        expect(chat.busy).toBe(true);
        chat.stop();
        await pending;
        expect(chat.messages[1].state).toBe("stopped");
        expect(chat.messages[1].text).toBe("part");
        expect(chat.busy).toBe(false);
    });

    it("gives stopped for an aborted error after stop", async () => {
        const chat = makeChat(fakeProvider((req) => waitAbort(req)));
        const pending = chat.send("hi");
        chat.stop();
        await pending;
        expect(chat.messages[1].state).toBe("stopped");
        expect(chat.messages[1].error).toBeNull();
    });

    it("marks the message failed with a redacted error", async () => {
        const chat = makeChat(
            fakeProvider(async () => {
                throw new ProviderError("http", "HTTP 401: bad key ***", 401);
            })
        );
        await chat.send("hi");
        const last = chat.messages[1];
        expect(last.state).toBe("failed");
        expect(last.error).toEqual({ text: "HTTP 401: bad key ***" });
        expect(JSON.stringify(chat.messages)).not.toContain("sk-secret");
    });

    it("gives a catalog key for a network error", async () => {
        const chat = makeChat(
            fakeProvider(async () => {
                throw new ProviderError("network", "Failed to fetch");
            })
        );
        await chat.send("hi");
        expect(chat.messages[1].state).toBe("failed");
        expect(chat.messages[1].error).toEqual({ key: "chat.networkError" });
    });

    it("gives a catalog key for a parse error", async () => {
        const chat = makeChat(
            fakeProvider(async () => {
                throw new ProviderError("parse", "The response is not valid JSON.");
            })
        );
        await chat.send("hi");
        expect(chat.messages[1].error).toEqual({ key: "chat.badReply" });
    });

    it("does not reject when the provider throws", async () => {
        const chat = makeChat(
            fakeProvider(async () => {
                throw new Error("boom sk-secret");
            })
        );
        await expect(chat.send("x")).resolves.toBeUndefined();
        expect(chat.messages[1].error).toEqual({ key: "chat.failed" });
        expect(chat.busy).toBe(false);
    });

    it("skips failed messages in the history", async () => {
        const requests: ChatRequest[] = [];
        let fail = true;
        const chat = makeChat(
            fakeProvider(async () => {
                if (fail) {
                    fail = false;
                    throw new Error("x");
                }
                return done("ok");
            }, requests)
        );
        await chat.send("q1");
        await chat.send("q2");
        expect(requests[1].messages.map((m) => m.content)).toEqual(["SYS", "q2"]);
    });

    it("skips a question whose reply was stopped with empty text", async () => {
        const requests: ChatRequest[] = [];
        let first = true;
        const chat = makeChat(
            fakeProvider((req) => {
                if (first) {
                    first = false;
                    return waitAbort(req);
                }
                return Promise.resolve(done("ok"));
            }, requests)
        );
        const pending = chat.send("q1");
        chat.stop();
        await pending;
        await chat.send("q2");
        expect(requests[1].messages.map((m) => m.content)).toEqual(["SYS", "q2"]);
    });

    it("refuses to send without a provider", async () => {
        const chat = makeChat(null);
        await chat.send("hi");
        const last = chat.messages[chat.messages.length - 1];
        expect(last.state).toBe("failed");
        expect(last.error).toEqual({ key: "chat.noProvider" });
        expect(chat.busy).toBe(false);
    });

    it("ignores a second send while busy and a blank text", async () => {
        const requests: ChatRequest[] = [];
        const chat = makeChat(fakeProvider((req) => waitAbort(req), requests));
        const pending = chat.send("one");
        await chat.send("two");
        await chat.send("   ");
        expect(requests).toHaveLength(1);
        expect(chat.messages).toHaveLength(2);
        chat.stop();
        await pending;
    });

    it("clear stops a running request and empties the list", async () => {
        const chat = makeChat(fakeProvider((req) => waitAbort(req)));
        const pending = chat.send("hi");
        chat.clear();
        await pending;
        expect(chat.messages).toEqual([]);
        expect(chat.busy).toBe(false);
    });
});
