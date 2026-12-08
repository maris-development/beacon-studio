import { describe, expect, it } from "vitest";
import {
    FINAL_NOTE,
    LOOP_LIMITS,
    looksLikeToolCallText,
    runLoop,
    type LoopDeps,
    type LoopEvent
} from "../loop";
import type { ChatMessage, ChatResult, ToolCall, ToolOutcome } from "../types";

const NOT_RUN = '{"error":"Not run: the step limit is reached."}';

function reply(text: string, calls: ToolCall[] = []): ChatResult {
    const message: ChatMessage = { role: "assistant", content: text };
    if (calls.length === 0) {
        return { message, finish: "stop", usage: null };
    }
    message.toolCalls = calls;
    return { message, finish: "tool_calls", usage: null };
}

function call(id: string, name = "list_tables"): ToolCall {
    return { id, name, arguments: "{}" };
}

interface Fake {
    deps: LoopDeps;
    modelCalls: ChatMessage[][];
    toolRuns: ToolCall[];
    events: LoopEvent[];
    toolOffers: boolean[];
}

function fake(
    results: ChatResult[] | ((index: number) => ChatResult),
    outcome: (call: ToolCall, index: number) => ToolOutcome = () => ({ ok: true, content: "{}" }),
    final: ChatResult = reply("")
): Fake {
    const state: Fake = {
        modelCalls: [],
        toolRuns: [],
        events: [],
        toolOffers: [],
        deps: null as unknown as LoopDeps
    };
    let ids = 0;
    state.deps = {
        tools: [],
        callId: () => {
            ids += 1;
            return `n${ids}`;
        },
        callModel: async (messages, onText, options) => {
            const index = state.modelCalls.length;
            state.modelCalls.push([...messages]);
            state.toolOffers.push(options.tools);
            let result: ChatResult;
            if (!options.tools) {
                result = final;
            } else if (typeof results === "function") {
                result = results(index);
            } else {
                result = results[index];
            }
            if (result.message.content) {
                onText(result.message.content);
            }
            return result;
        },
        runTool: async (toolCall) => {
            state.toolRuns.push(toolCall);
            return outcome(toolCall, state.toolRuns.length - 1);
        },
        onEvent: (event) => state.events.push(event)
    };
    return state;
}

const START: ChatMessage[] = [
    { role: "system", content: "SYS" },
    { role: "user", content: "q" }
];

describe("runLoop", () => {
    it("returns done after a reply without tool calls", async () => {
        const f = fake([reply("Hi")]);
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("done");
        expect(result.added).toEqual([{ role: "assistant", content: "Hi" }]);
    });

    it("runs tool calls in order and adds one tool message per call", async () => {
        const f = fake(
            [reply("", [call("a"), call("b", "describe_table")]), reply("Done")],
            (c) => ({
                ok: true,
                content: `{"id":"${c.id}"}`
            })
        );
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("done");
        expect(result.added.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "assistant"]);
        expect(result.added[1]).toEqual({ role: "tool", content: '{"id":"n1"}', toolCallId: "n1" });
        expect(result.added[2]).toEqual({ role: "tool", content: '{"id":"n2"}', toolCallId: "n2" });
        expect(f.toolRuns.map((c) => c.id)).toEqual(["n1", "n2"]);
        expect(f.modelCalls[1]).toEqual([...START, ...result.added.slice(0, 3)]);
    });

    it("allows 16 model calls and 32 tool calls", () => {
        expect(LOOP_LIMITS).toEqual({ modelCalls: 16, toolCalls: 32, sameToolErrors: 3 });
    });

    it("stops at the model call limit", async () => {
        const f = fake((index) => reply("", [call(`c${index}`)]));
        const result = await runLoop(START, f.deps, { ...LOOP_LIMITS, modelCalls: 3 });
        expect(f.toolOffers).toEqual([true, true, true, false]);
        expect(result.end).toBe("modelLimit");
        expect(result.added[result.added.length - 1].role).toBe("tool");
    });

    it("asks for a final answer without tools at a limit", async () => {
        const f = fake([reply("", [call("a"), call("b"), call("c")])], undefined, reply("Final."));
        const result = await runLoop(START, f.deps, { ...LOOP_LIMITS, toolCalls: 2 });
        expect(result.end).toBe("toolLimit");
        expect(f.toolOffers).toEqual([true, false]);
        const last = f.modelCalls[1];
        expect(last[last.length - 1]).toEqual({ role: "user", content: FINAL_NOTE });
        expect(result.added.map((m) => m.role)).toEqual([
            "assistant",
            "tool",
            "tool",
            "tool",
            "assistant"
        ]);
        expect(result.added[4]).toEqual({ role: "assistant", content: "Final." });
    });

    it("asks for a final answer after repeated errors", async () => {
        const f = fake(
            (index) => reply("", [call(`c${index}`)]),
            () => ({ ok: false, content: '{"error":"bad"}' }),
            reply("The tool fails.")
        );
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("repeatedErrors");
        expect(result.added[result.added.length - 1]).toEqual({
            role: "assistant",
            content: "The tool fails."
        });
    });

    it("keeps no tool calls of the final reply", async () => {
        const f = fake([reply("", [call("a"), call("b")])], undefined, reply("Part.", [call("x")]));
        const result = await runLoop(START, f.deps, { ...LOOP_LIMITS, toolCalls: 1 });
        expect(result.added[result.added.length - 1]).toEqual({
            role: "assistant",
            content: "Part."
        });
        expect(f.toolRuns.map((c) => c.id)).toEqual(["n1"]);
    });

    it("adds no message for an empty final reply", async () => {
        const f = fake([reply("", [call("a"), call("b")])]);
        const result = await runLoop(START, f.deps, { ...LOOP_LIMITS, toolCalls: 1 });
        expect(result.added[result.added.length - 1].role).toBe("tool");
    });

    it("answers every unrun tool call at the tool limit", async () => {
        const f = fake([reply("", [call("a"), call("b"), call("c")])]);
        const result = await runLoop(START, f.deps, { ...LOOP_LIMITS, toolCalls: 2 });
        expect(result.end).toBe("toolLimit");
        expect(f.toolRuns.length).toBe(2);
        expect(result.added.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "tool"]);
        expect(result.added[3]).toEqual({ role: "tool", content: NOT_RUN, toolCallId: "n3" });
    });

    it("stops after three errors in a row on the same tool", async () => {
        const f = fake(
            (index) => reply("", [call(`c${index}`)]),
            () => ({ ok: false, content: '{"error":"bad"}' })
        );
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("repeatedErrors");
        expect(f.toolRuns.length).toBe(3);
        expect(f.toolOffers).toEqual([true, true, true, false]);
    });

    it("answers the other calls of the reply after repeated errors", async () => {
        const f = fake([reply("", [call("a"), call("b"), call("c"), call("d")])], () => ({
            ok: false,
            content: '{"error":"bad"}'
        }));
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("repeatedErrors");
        expect(result.added[4]).toEqual({ role: "tool", content: NOT_RUN, toolCallId: "n4" });
    });

    it("resets the error count after a success", async () => {
        const f = fake(
            (index) => {
                if (index < 4) {
                    return reply("", [call(`c${index}`)]);
                }
                return reply("End");
            },
            (_c, index) => {
                if (index === 2) {
                    return { ok: true, content: "{}" };
                }
                return { ok: false, content: '{"error":"bad"}' };
            }
        );
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("done");
        expect(f.toolRuns.length).toBe(4);
    });

    it("counts errors per tool", async () => {
        const f = fake(
            (index) => {
                if (index >= 4) {
                    return reply("End");
                }
                if (index % 2 === 0) {
                    return reply("", [call(`c${index}`, "list_tables")]);
                }
                return reply("", [call(`c${index}`, "describe_table")]);
            },
            () => ({ ok: false, content: '{"error":"bad"}' })
        );
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("done");
    });

    it("ends with toolCallInText for a JSON tool call in the text", async () => {
        const f = fake([reply('{"name":"list_tables","arguments":{}}')]);
        f.deps.tools = [{ name: "list_tables", description: "", parameters: {} }];
        const result = await runLoop(START, f.deps);
        expect(result.end).toBe("toolCallInText");
        expect(result.added).toEqual([
            { role: "assistant", content: '{"name":"list_tables","arguments":{}}' }
        ]);
    });

    it("does not flag plain JSON without a tool name", async () => {
        const f = fake([reply('{"name":"Alice","age":3}')]);
        f.deps.tools = [{ name: "list_tables", description: "", parameters: {} }];
        expect((await runLoop(START, f.deps)).end).toBe("done");
    });

    it("emits text, toolStart and toolEnd events", async () => {
        const f = fake([reply("Look", [call("a")]), reply("Done")]);
        await runLoop(START, f.deps);
        expect(f.events).toEqual([
            { type: "text", delta: "Look" },
            { type: "toolStart", call: call("n1") },
            { type: "toolEnd", id: "n1", outcome: { ok: true, content: "{}" } },
            { type: "text", delta: "Done" }
        ]);
    });

    it("gives each call a new id, also when the provider repeats one", async () => {
        const f = fake([reply("", [call("call_0")]), reply("", [call("call_0")]), reply("Done")]);
        const result = await runLoop(START, f.deps);
        const starts = f.events.flatMap((e) => {
            if (e.type === "toolStart") {
                return [e.call.id];
            }
            return [];
        });
        expect(starts).toEqual(["n1", "n2"]);
        expect(result.added[0].toolCalls?.map((c) => c.id)).toEqual(["n1"]);
        expect(result.added[1]).toMatchObject({ role: "tool", toolCallId: "n1" });
        expect(result.added[2].toolCalls?.map((c) => c.id)).toEqual(["n2"]);
        expect(result.added[3]).toMatchObject({ role: "tool", toolCallId: "n2" });
        expect(f.toolRuns.map((c) => c.id)).toEqual(["n1", "n2"]);
    });

    it("passes a runTool error to the caller", async () => {
        const f = fake([reply("", [call("a")])]);
        f.deps.runTool = async () => {
            throw new Error("stopped");
        };
        await expect(runLoop(START, f.deps)).rejects.toThrow("stopped");
    });
});

describe("looksLikeToolCallText", () => {
    const names = ["list_tables", "describe_table"];

    it("finds a tool_call tag", () => {
        expect(looksLikeToolCallText('<tool_call>{"name":"x"}</tool_call>', names)).toBe(true);
    });

    it("finds a JSON call in a code fence", () => {
        expect(
            looksLikeToolCallText('```json\n{"name":"describe_table","arguments":{}}\n```', names)
        ).toBe(true);
    });

    it("ignores prose", () => {
        expect(looksLikeToolCallText("Use list_tables to find tables.", names)).toBe(false);
    });
});
