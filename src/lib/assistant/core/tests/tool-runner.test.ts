import { describe, expect, it } from "vitest";
import { ToolError, type ToolContext, type ToolEntry } from "../tool-contract";
import { availableTools, runTool, toolDefinitions } from "../tool-runner";

const ctx: ToolContext = {
    permissions: {
        descriptions: true,
        statistics: false,
        rows: false,
        sql: false,
        ownLanguage: false,
        count: false
    },
    signal: new AbortController().signal,
    approve: async () => false
};

function entry(run: ToolEntry["run"]): ToolEntry {
    return {
        name: "echo",
        description: "Echo the text.",
        parameters: {
            type: "object",
            properties: { text: { type: ["string", "null"] } },
            required: ["text"],
            additionalProperties: false
        },
        run
    };
}

const echo = entry(async (args) => ({ said: args.text }));

function call(name: string, args: string) {
    return { id: "c1", name, arguments: args };
}

describe("tool runner", () => {
    it("gives one definition per entry", () => {
        expect(toolDefinitions([echo])).toEqual([
            { name: "echo", description: "Echo the text.", parameters: echo.parameters }
        ]);
    });

    it("runs a valid call and returns JSON", async () => {
        expect(await runTool([echo], call("echo", '{"text":"hi"}'), ctx)).toEqual({
            ok: true,
            content: '{"said":"hi"}'
        });
    });

    it("gives an error for an unknown tool", async () => {
        expect(await runTool([echo], call("nope", "{}"), ctx)).toEqual({
            ok: false,
            content: '{"error":"Unknown tool \\"nope\\"."}'
        });
    });

    it("gives the parse message for invalid JSON", async () => {
        const outcome = await runTool([echo], call("echo", "{text:"), ctx);
        expect(outcome.ok).toBe(false);
        expect(JSON.parse(outcome.content).error).toMatch(/^The arguments are not valid JSON: /);
    });

    it("reads empty arguments as an empty object", async () => {
        expect(await runTool([echo], call("echo", ""), ctx)).toEqual({
            ok: true,
            content: '{"said":null}'
        });
    });

    it("gives the validator error", async () => {
        expect(await runTool([echo], call("echo", '{"text":3}'), ctx)).toEqual({
            ok: false,
            content: '{"error":"text: must be a string or null"}'
        });
    });

    it("passes a ToolError message", async () => {
        const failing = entry(async () => {
            throw new ToolError("No node.");
        });
        expect(await runTool([failing], call("echo", "{}"), ctx)).toEqual({
            ok: false,
            content: '{"error":"No node."}'
        });
    });

    it("cuts a long error to 300 characters", async () => {
        const failing = entry(async () => {
            throw new Error("x".repeat(500));
        });
        const outcome = await runTool([failing], call("echo", "{}"), ctx);
        const error: string = JSON.parse(outcome.content).error;
        expect(outcome.ok).toBe(false);
        expect(error.startsWith("The tool failed. xxx")).toBe(true);
        expect(error.length).toBe(300);
    });

    it("passes the context to run", async () => {
        let seen: ToolContext | null = null;
        const spy = entry(async (_args, context) => {
            seen = context;
            return {};
        });
        await runTool([spy], call("echo", "{}"), ctx);
        expect(seen).toBe(ctx);
    });

    it("passes approve to the tool", async () => {
        const approve = async () => true;
        let seen: ToolContext | null = null;
        const spy = entry(async (_args, context) => {
            seen = context;
            return {};
        });
        await runTool([spy], call("echo", "{}"), { ...ctx, approve });
        expect(seen.approve).toBe(approve);
        expect(await seen.approve({ kind: "preview", node: "n", statements: [], json: null })).toBe(
            true
        );
    });

    it("leaves a tool out of the list without its permission", () => {
        const guarded: ToolEntry = { ...echo, permission: "count" };
        expect(availableTools([echo, guarded], ctx.permissions)).toEqual([echo]);
        const on = { ...ctx.permissions, count: true };
        expect(availableTools([echo, guarded], on)).toEqual([echo, guarded]);
    });

    it("refuses a call to a tool without its permission", async () => {
        const guarded: ToolEntry = { ...echo, permission: "count" };
        const outcome = await runTool([guarded], call("echo", '{"text":"hi"}'), ctx);
        expect(outcome).toEqual({
            ok: false,
            content: '{"error":"Counting rows is off in the assistant settings."}'
        });
    });
});
