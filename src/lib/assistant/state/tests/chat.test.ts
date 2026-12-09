import { describe, expect, it, vi } from "vitest";
import { AssistantChat, type ChatDeps, type DisplayMessage, type Toolkit } from "../chat.svelte";
import type { ChatRecord, TabEntry } from "../chat-history";
import { ASSISTANT_VERSION } from "../../core/version";
import { makeEmptyDraft } from "@/query/draft";
import { makeBlock, makeBuilder, NODE } from "../../core/tools/tests/fixtures";
import {
    ProviderError,
    type ChatRequest,
    type ChatResult,
    type ToolCall,
    type ToolDefinition,
    type ToolOutcome
} from "../../core/chat-protocol";
import { DENIED_ERROR, type ApprovalRequest } from "../../core/tool-contract";
import type { Provider } from "../../core/provider";

type Handler = (req: ChatRequest) => Promise<ChatResult>;

function done(text: string): ChatResult {
    return { message: { role: "assistant", content: text } };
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

// The history deps of a test that does not look at the history.
const HISTORY_DEPS = {
    builder: makeBuilder(),
    node: () => NODE,
    save: async () => true,
    writeTab: () => {}
};

interface SavedCall {
    record: ChatRecord;
    create: boolean;
}

function makeChat(
    provider: Provider | null,
    toolkit: Toolkit | null = null,
    overrides: Partial<ChatDeps> = {}
) {
    return new AssistantChat({
        makeProvider: () => provider,
        systemPrompt: () => "SYS",
        toolkit: () => toolkit,
        prepare: async () => {},
        builder: makeBuilder(),
        node: () => NODE,
        save: async () => true,
        writeTab: () => {},
        ...overrides
    });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function toolReply(...calls: ToolCall[]): ChatResult {
    return { message: { role: "assistant", content: "", toolCalls: calls } };
}

const DEFINITION: ToolDefinition = { name: "list_tables", description: "List.", parameters: {} };

function fakeToolkit(outcome: ToolOutcome = { ok: true, content: '{"tables":[]}' }): Toolkit {
    return { definitions: [DEFINITION], run: async () => outcome };
}

function queued(results: ChatResult[], requests: ChatRequest[] = []): Provider {
    let index = 0;
    return fakeProvider(async () => {
        const result = results[Math.min(index, results.length - 1)];
        index += 1;
        return result;
    }, requests);
}

const CALL: ToolCall = { id: "t1", name: "list_tables", arguments: "{}" };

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
        await tick();
        chat.stop();
        await pending;
        expect(chat.messages[1].state).toBe("stopped");
        expect(chat.messages[1].text).toBe("part");
        expect(chat.busy).toBe(false);
    });

    it("gives stopped for an aborted error after stop", async () => {
        const chat = makeChat(fakeProvider((req) => waitAbort(req)));
        const pending = chat.send("hi");
        await tick();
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
        await tick();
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

    it("restores the token before it builds the provider", async () => {
        let token = "";
        const seen: string[] = [];
        const events: string[] = [];
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            prepare: async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                token = "sk-1";
                events.push("prepared");
            },
            makeProvider: () => {
                events.push("provider");
                seen.push(token);
                return fakeProvider(async () => done("a"));
            },
            systemPrompt: () => "SYS",
            toolkit: () => null
        });
        await chat.send("hi");
        expect(events).toEqual(["prepared", "provider"]);
        expect(seen).toEqual(["sk-1"]);
    });

    it("sends also when prepare fails", async () => {
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            prepare: async () => {
                throw new Error("vault");
            },
            makeProvider: () => fakeProvider(async () => done("a")),
            systemPrompt: () => "SYS",
            toolkit: () => null
        });
        await chat.send("hi");
        expect(chat.messages[chat.messages.length - 1].state).toBe("done");
        expect(chat.busy).toBe(false);
    });

    it("stops a send that waits for prepare", async () => {
        const requests: ChatRequest[] = [];
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            prepare: () => new Promise((resolve) => setTimeout(resolve, 5)),
            makeProvider: () => fakeProvider(async () => done("a"), requests),
            systemPrompt: () => "SYS",
            toolkit: () => null
        });
        const pending = chat.send("hi");
        chat.stop();
        await pending;
        expect(requests).toHaveLength(0);
        expect(chat.messages[1].state).toBe("stopped");
        expect(chat.busy).toBe(false);
    });

    it("fails the reply and frees the chat when makeProvider throws", async () => {
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            prepare: async () => {},
            makeProvider: () => {
                throw new Error("boom");
            },
            systemPrompt: () => "SYS",
            toolkit: () => null
        });
        await chat.send("hi");
        expect(chat.messages[1].state).toBe("failed");
        expect(chat.busy).toBe(false);
    });

    it("ignores a second send while prepare runs", async () => {
        const makeProvider = vi.fn(() => fakeProvider(async () => done("a")));
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            prepare: () => new Promise((resolve) => setTimeout(resolve, 5)),
            makeProvider,
            systemPrompt: () => "SYS",
            toolkit: () => null
        });
        const first = chat.send("one");
        await chat.send("two");
        await first;
        expect(makeProvider).toHaveBeenCalledTimes(1);
        expect(chat.messages).toHaveLength(2);
    });

    it("ignores a second send while busy and a blank text", async () => {
        const requests: ChatRequest[] = [];
        const chat = makeChat(fakeProvider((req) => waitAbort(req), requests));
        const pending = chat.send("one");
        await chat.send("two");
        await chat.send("   ");
        await tick();
        expect(requests).toHaveLength(1);
        expect(chat.messages).toHaveLength(2);
        chat.stop();
        await pending;
    });

    it("clear stops a running request and empties the list", async () => {
        const chat = makeChat(fakeProvider((req) => waitAbort(req)));
        const pending = chat.send("hi");
        await tick();
        chat.clear();
        await pending;
        expect(chat.messages).toEqual([]);
        expect(chat.busy).toBe(false);
    });
});

describe("AssistantChat with tools", () => {
    it("runs a tool call and shows a tool row", async () => {
        const chat = makeChat(queued([toolReply(CALL), done("Two tables.")]), fakeToolkit());
        await chat.send("tables?");
        const reply = chat.messages[1];
        expect(reply.tools).toEqual([
            {
                id: "call_1",
                name: "list_tables",
                args: "{}",
                state: "done",
                error: null,
                approval: null
            }
        ]);
        expect(reply.text).toBe("Two tables.");
        expect(reply.state).toBe("done");
        expect(reply.notice).toBeNull();
    });

    it("marks a tool row failed with the error text", async () => {
        const chat = makeChat(
            queued([toolReply(CALL), done("Sorry.")]),
            fakeToolkit({ ok: false, content: '{"error":"No node."}' })
        );
        await chat.send("tables?");
        expect(chat.messages[1].tools[0]).toMatchObject({ state: "failed", error: "No node." });
    });

    it("cuts long arguments of a tool row", async () => {
        const long: ToolCall = { ...CALL, arguments: JSON.stringify({ search: "x".repeat(300) }) };
        const chat = makeChat(queued([toolReply(long), done("ok")]), fakeToolkit());
        await chat.send("q");
        expect(chat.messages[1].tools[0].args.length).toBe(200);
    });

    it("sends the tool messages of an earlier turn in the history", async () => {
        const requests: ChatRequest[] = [];
        const chat = makeChat(
            queued([toolReply(CALL), done("a1"), done("a2")], requests),
            fakeToolkit()
        );
        await chat.send("q1");
        await chat.send("q2");
        expect(requests[2].messages).toEqual([
            { role: "system", content: "SYS" },
            { role: "user", content: "q1" },
            { role: "assistant", content: "", toolCalls: [{ ...CALL, id: "call_1" }] },
            { role: "tool", content: '{"tables":[]}', toolCallId: "call_1" },
            { role: "assistant", content: "a1" },
            { role: "user", content: "q2" }
        ]);
    });

    it("keeps a stopped turn as text only", async () => {
        const requests: ChatRequest[] = [];
        let index = 0;
        const chat: AssistantChat = makeChat(
            fakeProvider(async (req) => {
                index += 1;
                if (index === 1) {
                    req.onText?.("Looking.");
                    return toolReply(CALL);
                }
                if (index === 2) {
                    const aborted = waitAbort(req);
                    chat.stop();
                    return aborted;
                }
                return done("a2");
            }, requests),
            fakeToolkit()
        );
        await chat.send("q1");
        expect(chat.messages[1].state).toBe("stopped");
        await chat.send("q2");
        const last = requests[requests.length - 1].messages;
        expect(last.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
        expect(last[2]).toEqual({ role: "assistant", content: "Looking." });
    });

    it("names the limit in the notice", async () => {
        const calls = Array.from({ length: 33 }, (_, i) => ({ ...CALL, id: `t${i}` }));
        const toolChat = makeChat(queued([toolReply(...calls), done("x")]), fakeToolkit());
        await toolChat.send("q");
        expect(toolChat.messages[1].notice).toBe("toolLimit");
        expect(toolChat.messages[1].noticeValues).toEqual({ count: 32 });
        const modelChat = makeChat(
            fakeProvider(async () => toolReply(CALL)),
            fakeToolkit()
        );
        await modelChat.send("q");
        expect(modelChat.messages[1].notice).toBe("modelLimit");
        expect(modelChat.messages[1].noticeValues).toEqual({ count: 16 });
    });

    it("sets the notice at the tool limit", async () => {
        const calls = Array.from({ length: 33 }, (_, i) => ({ ...CALL, id: `t${i}` }));
        const requests: ChatRequest[] = [];
        const chat = makeChat(
            queued([toolReply(...calls), done("Partial answer."), done("q2 answer")], requests),
            fakeToolkit()
        );
        await chat.send("q1");
        expect(chat.messages[1].notice).toBe("toolLimit");
        expect(chat.messages[1].state).toBe("done");
        expect(chat.messages[1].tools).toHaveLength(32);
        expect(chat.messages[1].text).toBe("Partial answer.");
        expect(requests[1].tools).toBeUndefined();
        await chat.send("q2");
        const history = requests[2].messages;
        expect(history.filter((m) => m.role === "tool")).toHaveLength(33);
        expect(history.filter((m) => m.role === "user").map((m) => m.content)).toEqual([
            "q1",
            "q2"
        ]);
    });

    it("sends the tool definitions with each model call", async () => {
        const requests: ChatRequest[] = [];
        const chat = makeChat(queued([toolReply(CALL), done("ok")], requests), fakeToolkit());
        await chat.send("q");
        expect(requests).toHaveLength(2);
        expect(requests[0].tools).toEqual([DEFINITION]);
        expect(requests[1].tools).toEqual([DEFINITION]);
    });

    it("trims the start of the answer after a tool call", async () => {
        let index = 0;
        const chat = makeChat(
            fakeProvider(async (req) => {
                index += 1;
                if (index === 1) {
                    req.onText?.("\nLooking.");
                    return toolReply(CALL);
                }
                req.onText?.("\n\nFound two.");
                return done("");
            }),
            fakeToolkit()
        );
        await chat.send("q");
        expect(chat.messages[1].text).toBe("Found two.");
    });

    it("shows only the text of the last model call", async () => {
        let index = 0;
        const seen: string[] = [];
        const requests: ChatRequest[] = [];
        const chat: AssistantChat = makeChat(
            fakeProvider(async (req) => {
                index += 1;
                if (index < 3) {
                    req.onText?.(`Step ${index}.`);
                    seen.push(chat.messages[1].text);
                    return {
                        ...toolReply({ ...CALL, id: `t${index}` }),
                        message: {
                            role: "assistant",
                            content: `Step ${index}.`,
                            toolCalls: [{ ...CALL, id: `t${index}` }]
                        }
                    };
                }
                req.onText?.("Done.");
                return done("Done.");
            }, requests),
            fakeToolkit()
        );
        await chat.send("q");
        expect(seen).toEqual(["Step 1.", "Step 2."]);
        expect(chat.messages[1].text).toBe("Done.");
        expect(requests[2].messages.map((m) => m.content)).toContain("Step 2.");
    });

    it("uses the content of a reply without stream deltas", async () => {
        const chat = makeChat(queued([toolReply(CALL), done("\nPlain.")]), fakeToolkit());
        await chat.send("q");
        expect(chat.messages[1].text).toBe("Plain.");
    });

    it("clears the transcript on clear", async () => {
        const requests: ChatRequest[] = [];
        const chat = makeChat(
            queued([toolReply(CALL), done("a1"), done("a2")], requests),
            fakeToolkit()
        );
        await chat.send("q1");
        chat.clear();
        await chat.send("q2");
        expect(requests[2].messages.map((m) => m.role)).toEqual(["system", "user"]);
    });

    it("stops a running tool at once", async () => {
        const slow: Toolkit = { definitions: [DEFINITION], run: () => new Promise(() => {}) };
        const chat = makeChat(queued([toolReply(CALL)]), slow);
        const pending = chat.send("q");
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(chat.messages[1].tools[0].state).toBe("running");
        chat.stop();
        await pending;
        expect(chat.busy).toBe(false);
        expect(chat.messages[1].state).toBe("stopped");
        expect(chat.messages[1].tools[0].state).toBe("failed");
    });

    it("keeps a turn cleared during the run out of the new chat", async () => {
        const requests: ChatRequest[] = [];
        let index = 0;
        const chat: AssistantChat = makeChat(
            fakeProvider(async (req) => {
                index += 1;
                if (index === 1) {
                    req.onText?.("Partial.");
                    const aborted = waitAbort(req);
                    chat.clear();
                    return aborted;
                }
                return done("a2");
            }, requests),
            fakeToolkit()
        );
        await chat.send("q1");
        await chat.send("q2");
        expect(requests[1].messages.map((m) => m.content)).toEqual(["SYS", "q2"]);
    });

    it("asks the toolkit at each user message", async () => {
        let asked = 0;
        const requests: ChatRequest[] = [];
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            makeProvider: () => queued([done("a1"), done("a2")], requests),
            prepare: async () => {},
            systemPrompt: () => "SYS",
            toolkit: () => {
                asked += 1;
                return {
                    definitions: [{ ...DEFINITION, name: `tool_${asked}` }],
                    run: async () => ({ ok: true, content: "{}" })
                };
            }
        });
        await chat.send("q1");
        await chat.send("q2");
        expect(asked).toBeGreaterThanOrEqual(2);
        expect(requests[1].tools?.[0].name).not.toBe(requests[0].tools?.[0].name);
    });

    it("offers a tool that appears after a navigation in the next step", async () => {
        const setChart: ToolDefinition = { ...DEFINITION, name: "set_chart" };
        const show: ToolDefinition = { ...DEFINITION, name: "show_view" };
        const runA = vi.fn(async () => ({ ok: true, content: "{}" }));
        const runB = vi.fn(async (call: ToolCall) => ({ ok: call.name !== "", content: "{}" }));
        let asked = 0;
        const requests: ChatRequest[] = [];
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            makeProvider: () =>
                queued(
                    [
                        toolReply({ id: "x", name: "show_view", arguments: "{}" }),
                        toolReply({ id: "y", name: "set_chart", arguments: "{}" }),
                        done("ok")
                    ],
                    requests
                ),
            prepare: async () => {},
            systemPrompt: () => "SYS",
            toolkit: () => {
                asked += 1;
                if (asked <= 2) {
                    return { definitions: [show], run: runA };
                }
                return { definitions: [show, setChart], run: runB };
            }
        });
        await chat.send("q");
        expect(requests[0].tools?.map((tool) => tool.name)).toEqual(["show_view"]);
        expect(requests[1].tools?.map((tool) => tool.name)).toEqual(["show_view", "set_chart"]);
        expect(runB).toHaveBeenCalledTimes(1);
        expect(runB.mock.calls[0][0]).toMatchObject({ name: "set_chart" });
        expect(chat.messages[1].tools[1]).toMatchObject({ name: "set_chart", state: "done" });
    });

    it("sends a new system prompt with each model call", async () => {
        const prompts = ["page: workbench", "page: chart"];
        let index = 0;
        const requests: ChatRequest[] = [];
        const chat = new AssistantChat({
            ...HISTORY_DEPS,
            makeProvider: () => queued([toolReply(CALL), done("ok")], requests),
            prepare: async () => {},
            systemPrompt: () => prompts[Math.min(index++, prompts.length - 1)],
            toolkit: () => fakeToolkit()
        });
        await chat.send("q");
        expect(requests[0].messages[0].content).toBe("page: workbench");
        expect(requests[1].messages[0].content).toBe("page: chart");
    });

    describe("approval", () => {
        const REQUEST: ApprovalRequest = {
            kind: "preview",
            node: "Node A",
            statements: ["SELECT 1"],
            json: null
        };

        function approvalToolkit(seen: { answer: boolean | null } = { answer: null }): Toolkit {
            return {
                definitions: [DEFINITION],
                run: async (_call, _signal, approve) => {
                    seen.answer = await approve(REQUEST);
                    if (!seen.answer) {
                        return { ok: false, content: JSON.stringify({ error: DENIED_ERROR }) };
                    }
                    return { ok: true, content: "{}" };
                }
            };
        }

        function approvalChat(requests: ChatRequest[] = [], toolkit = approvalToolkit()) {
            return makeChat(queued([toolReply(CALL), done("end")], requests), toolkit);
        }

        it("shows an approval on the tool row", async () => {
            const chat = approvalChat();
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            const row = chat.messages[1].tools[0];
            expect(row.approval?.state).toBe("waiting");
            expect(row.approval?.request).toEqual(REQUEST);
            chat.answerApproval(row.id, true);
            await turn;
        });

        it("runs the tool after an approval", async () => {
            const seen = { answer: null as boolean | null };
            const chat = approvalChat([], approvalToolkit(seen));
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            chat.answerApproval(chat.messages[1].tools[0].id, true);
            await turn;
            const row = chat.messages[1].tools[0];
            expect(seen.answer).toBe(true);
            expect(row.approval?.state).toBe("approved");
            expect(row.state).toBe("done");
            expect(chat.waitingApproval).toBe(false);
        });

        it("returns the deny error", async () => {
            const requests: ChatRequest[] = [];
            const chat = approvalChat(requests);
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            chat.answerApproval(chat.messages[1].tools[0].id, false);
            await turn;
            const row = chat.messages[1].tools[0];
            expect(row.approval?.state).toBe("denied");
            expect(row.state).toBe("failed");
            const toolMessage = requests[1].messages.find((m) => m.role === "tool");
            expect(toolMessage?.content).toBe('{"error":"The user did not approve."}');
            expect(chat.messages[1].text).toBe("end");
        });

        it("a stop denies a waiting approval", async () => {
            const seen = { answer: null as boolean | null };
            const chat = approvalChat([], approvalToolkit(seen));
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            chat.stop();
            await turn;
            expect(seen.answer).toBe(false);
            expect(chat.messages[1].tools[0].approval?.state).toBe("denied");
            expect(chat.messages[1].state).toBe("stopped");
            expect(chat.waitingApproval).toBe(false);
        });

        it("denies a second approval on a waiting row", async () => {
            let second: boolean | null = null;
            const toolkit: Toolkit = {
                definitions: [DEFINITION],
                run: async (_call, _signal, approve) => {
                    const first = approve(REQUEST);
                    second = await approve(REQUEST);
                    const answer = await first;
                    return { ok: answer, content: "{}" };
                }
            };
            const chat = approvalChat([], toolkit);
            const turn = chat.send("q");
            await vi.waitFor(() => expect(second).toBe(false));
            expect(chat.messages[1].tools[0].approval?.state).toBe("waiting");
            chat.answerApproval(chat.messages[1].tools[0].id, true);
            await turn;
            expect(chat.messages[1].tools[0].state).toBe("done");
        });

        it("two steps with no provider ids get two cards, and an answer changes one row", async () => {
            const toolkit: Toolkit = {
                definitions: [DEFINITION],
                run: async (call, _signal, approve) => {
                    if (call.name === "preview_query") {
                        const answer = await approve(REQUEST);
                        return { ok: answer, content: "{}" };
                    }
                    return { ok: true, content: "{}" };
                }
            };
            const chat = makeChat(
                queued([
                    toolReply({ id: "", name: "list_tables", arguments: "{}" }),
                    toolReply({ id: "", name: "preview_query", arguments: "{}" }),
                    done("ok")
                ]),
                toolkit
            );
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            const reply = chat.messages[1];
            expect(reply.tools.map((row) => row.id)).toEqual(["call_1", "call_2"]);
            expect(reply.tools[0].approval).toBeNull();
            expect(reply.tools[1].approval?.state).toBe("waiting");
            chat.answerApproval("call_2", true);
            await turn;
            expect(reply.tools[1].approval?.state).toBe("approved");
            expect(reply.tools[0].approval).toBeNull();
        });

        it("a new card after a stop waits", async () => {
            const chat = makeChat(
                queued([toolReply(CALL), toolReply(CALL), done("end")]),
                approvalToolkit()
            );
            const first = chat.send("q1");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            chat.stop();
            await first;
            expect(chat.messages[1].tools[0].approval?.state).toBe("denied");
            const second = chat.send("q2");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            const rows = chat.messages[3].tools;
            expect(rows[0].approval?.state).toBe("waiting");
            expect(chat.messages[1].tools[0].approval?.state).toBe("denied");
            expect(rows[0].id).not.toBe(chat.messages[1].tools[0].id);
            chat.answerApproval(rows[0].id, true);
            await second;
        });

        it("ignores a second answer", async () => {
            const chat = approvalChat();
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            const id = chat.messages[1].tools[0].id;
            chat.answerApproval(id, true);
            chat.answerApproval(id, false);
            await turn;
            expect(chat.messages[1].tools[0].approval?.state).toBe("approved");
            expect(chat.messages[1].tools[0].state).toBe("done");
        });
    });

    describe("history", () => {
        function recording(saved: SavedCall[], answer: () => Promise<boolean> = async () => true) {
            return {
                save: async (record: ChatRecord, options: { create: boolean }) => {
                    saved.push({ record, create: options.create });
                    return answer();
                }
            };
        }

        function message(overrides: Partial<DisplayMessage>): DisplayMessage {
            return {
                id: "m1",
                role: "user",
                text: "q",
                state: "done",
                error: null,
                tools: [],
                notice: null,
                noticeValues: null,
                ...overrides
            };
        }

        function stored(overrides: Partial<ChatRecord> = {}): ChatRecord {
            return {
                format: 1,
                id: "chat-1",
                assistantVersion: ASSISTANT_VERSION,
                title: "q",
                node: NODE,
                createdAt: 1,
                updatedAt: 1,
                listedAt: 1,
                archived: false,
                target: null,
                messages: [
                    message({ id: "m1" }),
                    message({ id: "m7", role: "assistant", text: "a" })
                ],
                transcript: [
                    { role: "user", content: "q" },
                    {
                        role: "assistant",
                        content: "",
                        toolCalls: [{ id: "call_4", name: "list_tables", arguments: "{}" }]
                    },
                    { role: "tool", content: "{}", toolCallId: "call_4" },
                    { role: "assistant", content: "a" }
                ],
                ...overrides
            };
        }

        it("saves after the user message and at the end of the turn", async () => {
            const saved: SavedCall[] = [];
            const chat = makeChat(
                fakeProvider(async () => done("a1")),
                null,
                recording(saved)
            );
            await chat.send("  first line\nmore");
            await chat.whenSaved();
            expect(saved).toHaveLength(2);
            expect(saved[0].create).toBe(true);
            expect(saved[0].record.messages[1].state).toBe("streaming");
            expect(saved[1].create).toBe(false);
            expect(saved[1].record.messages[1].state).toBe("done");
            const record = saved[1].record;
            expect(record.id).toBe(chat.chatId);
            expect(record.title).toBe("first line");
            expect(record.node).toEqual(NODE);
            expect(record.assistantVersion).toBe(ASSISTANT_VERSION);
            expect(record.transcript).toEqual([
                { role: "user", content: "first line\nmore" },
                { role: "assistant", content: "a1" }
            ]);
        });

        it("saves at the end of a failed and a stopped turn", async () => {
            const saved: SavedCall[] = [];
            const failing = makeChat(
                fakeProvider(async () => {
                    throw new ProviderError("network", "down");
                }),
                null,
                recording(saved)
            );
            await failing.send("q");
            await failing.whenSaved();
            expect(saved.at(-1)?.record.messages[1].state).toBe("failed");

            const stopping = makeChat(
                fakeProvider((req) => waitAbort(req)),
                null,
                recording(saved)
            );
            const turn = stopping.send("q");
            await tick();
            stopping.stop();
            await turn;
            await stopping.whenSaved();
            expect(saved.at(-1)?.record.messages[1].state).toBe("stopped");
        });

        it("saves after an approval answer", async () => {
            const saved: SavedCall[] = [];
            const toolkit: Toolkit = {
                definitions: [DEFINITION],
                run: async (_call, _signal, approve) => {
                    await approve({
                        kind: "preview",
                        node: "A",
                        statements: ["SELECT 1"],
                        json: null
                    });
                    return { ok: true, content: "{}" };
                }
            };
            const chat = makeChat(
                queued([toolReply(CALL), done("end")]),
                toolkit,
                recording(saved)
            );
            const turn = chat.send("q");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            chat.answerApproval(chat.messages[1].tools[0].id, true);
            await turn;
            await chat.whenSaved();
            const states = saved.map((call) => call.record.messages[1].tools[0]?.approval?.state);
            expect(states).toContain("approved");
            expect(saved.length).toBeGreaterThanOrEqual(3);
        });

        it("saves no empty chat", async () => {
            const saved: SavedCall[] = [];
            const chat = makeChat(null, null, recording(saved));
            chat.clear();
            await chat.whenSaved();
            expect(saved).toEqual([]);
        });

        it("stops saving a chat that another tab deleted", async () => {
            const saved: SavedCall[] = [];
            let first = true;
            const answer = async () => {
                const result = first;
                first = false;
                return result;
            };
            const chat = makeChat(
                fakeProvider(async () => done("a")),
                null,
                recording(saved, answer)
            );
            await chat.send("q1");
            await chat.whenSaved();
            const count = saved.length;
            await chat.send("q2");
            await chat.whenSaved();
            expect(saved).toHaveLength(count);
        });

        it("saves a new chat after a clear while the old chat still saves", async () => {
            const ids = new Set<string>();
            const save = async (record: ChatRecord, options: { create: boolean }) => {
                if (!options.create && !ids.has(record.id)) {
                    return false;
                }
                ids.add(record.id);
                return true;
            };
            const toolkit: Toolkit = {
                definitions: [DEFINITION],
                run: async (_call, _signal, approve) => {
                    await approve({
                        kind: "preview",
                        node: "A",
                        statements: ["SELECT 1"],
                        json: null
                    });
                    return { ok: true, content: "{}" };
                }
            };
            const chat = makeChat(queued([toolReply(CALL), done("a"), done("b")]), toolkit, {
                save
            });
            const turn = chat.send("old");
            await vi.waitFor(() => expect(chat.waitingApproval).toBe(true));
            chat.clear();
            await turn;
            await chat.send("new");
            await chat.send("again");
            await chat.whenSaved();
            expect(ids.has(chat.chatId!)).toBe(true);
        });

        it("keeps a running turn when the user opens the chat that is open", async () => {
            const chat = makeChat(fakeProvider((req) => waitAbort(req)));
            const turn = chat.send("q");
            await tick();
            chat.open(stored({ id: chat.chatId! }), { continued: true });
            expect(chat.busy).toBe(true);
            expect(chat.messages[1].state).toBe("streaming");
            chat.stop();
            await turn;
        });

        it("ends the turn when a save rejects", async () => {
            const chat = makeChat(
                fakeProvider(async () => done("a")),
                null,
                {
                    save: async () => {
                        throw new Error("quota");
                    }
                }
            );
            await chat.send("q");
            await chat.whenSaved();
            expect(chat.messages[1].state).toBe("done");
        });

        it("repairs a turn that a reload broke", () => {
            const chat = makeChat(null);
            chat.open(
                stored({
                    messages: [
                        message({ id: "m1" }),
                        message({
                            id: "m2",
                            role: "assistant",
                            state: "streaming",
                            tools: [
                                {
                                    id: "call_1",
                                    name: "preview_query",
                                    args: "{}",
                                    state: "running",
                                    error: null,
                                    approval: {
                                        request: {
                                            kind: "preview",
                                            node: "A",
                                            statements: [],
                                            json: null
                                        },
                                        state: "waiting"
                                    }
                                }
                            ]
                        })
                    ]
                }),
                { continued: true }
            );
            const reply = chat.messages[1];
            expect(reply.state).toBe("stopped");
            expect(reply.tools[0].state).toBe("failed");
            expect(reply.tools[0].approval?.state).toBe("denied");
            expect(chat.waitingApproval).toBe(false);
        });

        it("goes on from the highest ids of an opened chat", async () => {
            const requests: ChatRequest[] = [];
            const chat = makeChat(
                queued([toolReply({ ...CALL, id: "x" }), done("b")], requests),
                fakeToolkit()
            );
            chat.open(stored(), { continued: true });
            await chat.send("q2");
            expect(chat.messages.slice(2).map((item) => item.id)).toEqual(["m8", "m9"]);
            expect(chat.messages[3].tools[0].id).toBe("call_5");
            expect(requests[0].messages.slice(1, 5)).toEqual(stored().transcript);
        });

        it("opens a chat of another version read-only", async () => {
            const saved: SavedCall[] = [];
            const chat = makeChat(
                fakeProvider(async () => done("a")),
                null,
                recording(saved)
            );
            chat.open(stored({ assistantVersion: ASSISTANT_VERSION + 1 }), { continued: true });
            expect(chat.readOnly).toEqual({ reason: "version" });
            await chat.send("q");
            expect(chat.messages).toHaveLength(2);
            expect(saved).toEqual([]);
        });

        it("opens an archived chat read-only until a restore", () => {
            const chat = makeChat(null);
            chat.open(stored({ archived: true }), { continued: true });
            expect(chat.readOnly).toEqual({ reason: "archived" });
            chat.markArchived(false);
            expect(chat.readOnly).toBeNull();
            chat.markArchived(true);
            expect(chat.readOnly).toEqual({ reason: "archived" });
        });

        it("gives the version reason when both apply", () => {
            const chat = makeChat(null);
            chat.open(stored({ archived: true, assistantVersion: 0 }), { continued: true });
            expect(chat.readOnly).toEqual({ reason: "version" });
            chat.markArchived(false);
            expect(chat.readOnly).toEqual({ reason: "version" });
        });

        it("goes back to the block of a continued chat and ends the warning", async () => {
            const targetBlock = vi.fn(async () => makeBlock());
            const target = { blockId: "b1", node: NODE, mode: "builder" as const, table: "ctd" };
            const call: ToolCall = { id: "x", name: "set_columns", arguments: "{}" };
            const chat = makeChat(queued([toolReply(call), done("ok")]), fakeToolkit(), {
                builder: makeBuilder({ targetBlock })
            });
            chat.open(stored({ target }), { continued: true });
            expect(chat.continued).toBe(true);
            await chat.send("change it");
            expect(targetBlock).toHaveBeenCalledWith(target);
            expect(chat.continued).toBe(false);
        });

        it("saves the block that a write tool used as the target", async () => {
            const saved: SavedCall[] = [];
            const block = makeBlock({
                id: "b9",
                draft: { ...makeEmptyDraft(), tableName: "argo" }
            });
            const call: ToolCall = { id: "x", name: "set_columns", arguments: "{}" };
            const chat = makeChat(queued([toolReply(call), done("ok")]), fakeToolkit(), {
                ...recording(saved),
                builder: makeBuilder({ block: () => block })
            });
            await chat.send("q");
            await chat.whenSaved();
            expect(saved.at(-1)?.record.target).toEqual({
                blockId: "b9",
                node: NODE,
                mode: "builder",
                table: "argo"
            });
        });

        it("keeps the chat of the tab in the tab entry", async () => {
            const entries: (TabEntry | null)[] = [];
            const target = { blockId: "b1", node: NODE, mode: "sql" as const };
            const chat = makeChat(
                fakeProvider(async () => done("a")),
                null,
                {
                    writeTab: (entry) => entries.push(entry)
                }
            );
            chat.open(stored({ target }), { continued: true });
            expect(entries.at(-1)).toEqual({ id: "chat-1", continued: true, targetPending: true });
            await chat.send("q");
            await chat.whenSaved();
            expect(entries.at(-1)).toEqual({ id: "chat-1", continued: false, targetPending: true });
            chat.clear();
            expect(entries.at(-1)).toBeNull();
            expect(chat.chatId).toBeNull();
        });

        it("restores the pending target of a reload", () => {
            const chat = makeChat(null);
            chat.open(stored({ target: { blockId: "b1", node: NODE, mode: "sql" } }), {
                continued: false,
                targetPending: true
            });
            expect(chat.continued).toBe(false);
            expect(chat.toRecord()?.id).toBe("chat-1");
        });
    });
});
