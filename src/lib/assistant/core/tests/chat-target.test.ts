import { describe, expect, it, vi } from "vitest";
import { makeEmptyDraft } from "@/query/draft";
import type { ToolOutcome } from "../chat-protocol";
import { runWithTarget, targetOf, type ChatTarget, type TargetState } from "../chat-target";
import { ToolError } from "../tool-contract";
import { NODE_GONE_ERROR } from "../tool-errors";
import { makeBlock, makeBuilder, NODE } from "../tools/tests/fixtures";

const TARGET: ChatTarget = { blockId: "b1", node: NODE, mode: "builder", table: "ctd" };
const OK: ToolOutcome = { ok: true, content: "{}" };

function call(name: string) {
    return { id: "c1", name, arguments: "{}" };
}

function draftWith(table: string) {
    return { ...makeEmptyDraft(), tableName: table };
}

describe("runWithTarget", () => {
    it("brings back the block of the chat before the first block tool", async () => {
        const targetBlock = vi.fn(async () => makeBlock());
        const builder = makeBuilder({ targetBlock });
        const state: TargetState = { target: TARGET, pending: true };
        const run = vi.fn(async () => OK);
        await runWithTarget(call("set_columns"), run, builder, state);
        await runWithTarget(call("set_columns"), run, builder, state);
        expect(targetBlock).toHaveBeenCalledTimes(1);
        expect(targetBlock).toHaveBeenCalledWith(TARGET);
        expect(run).toHaveBeenCalledTimes(2);
        expect(state.pending).toBe(false);
    });

    it("leaves a metadata tool alone", async () => {
        const targetBlock = vi.fn(async () => makeBlock());
        const state: TargetState = { target: TARGET, pending: true };
        await runWithTarget(
            call("list_tables"),
            async () => OK,
            makeBuilder({ targetBlock }),
            state
        );
        expect(targetBlock).not.toHaveBeenCalled();
        expect(state.pending).toBe(true);
    });

    it("waits for the workbench", async () => {
        const targetBlock = vi.fn(async () => makeBlock());
        const builder = makeBuilder({ page: () => "map", targetBlock });
        const state: TargetState = { target: TARGET, pending: true };
        await runWithTarget(call("get_query"), async () => OK, builder, state);
        expect(targetBlock).not.toHaveBeenCalled();
        expect(state.pending).toBe(true);
    });

    // set_table resets the active block, so it must reset the chat's block, not the user's.
    it("takes set_table to the block of the chat first", async () => {
        const order: string[] = [];
        const targetBlock = vi.fn(async () => {
            order.push("target");
            return makeBlock();
        });
        const state: TargetState = { target: TARGET, pending: true };
        const run = async () => {
            order.push("run");
            return OK;
        };
        await runWithTarget(call("set_table"), run, makeBuilder({ targetBlock }), state);
        expect(order).toEqual(["target", "run"]);
        expect(state.pending).toBe(false);
    });

    it("reports a gone node and tries again on the next block tool", async () => {
        const targetBlock = vi.fn(async () => {
            throw new ToolError(NODE_GONE_ERROR);
        });
        const state: TargetState = { target: TARGET, pending: true };
        const run = vi.fn(async () => OK);
        const outcome = await runWithTarget(
            call("set_columns"),
            run,
            makeBuilder({ targetBlock }),
            state
        );
        expect(outcome.ok).toBe(false);
        expect(JSON.parse(outcome.content)).toEqual({ error: NODE_GONE_ERROR });
        expect(run).not.toHaveBeenCalled();
        expect(state.pending).toBe(true);
    });

    it("stores the written block as the new target", async () => {
        const block = makeBlock({ id: "b2", draft: draftWith("argo") });
        const state: TargetState = { target: TARGET, pending: false };
        await runWithTarget(
            call("set_columns"),
            async () => OK,
            makeBuilder({ block: () => block }),
            state
        );
        expect(state.target).toEqual({ blockId: "b2", node: NODE, mode: "builder", table: "argo" });
    });

    it("keeps the target after a failed write or a read", async () => {
        const block = makeBlock({ id: "b2", draft: draftWith("argo") });
        const builder = makeBuilder({ block: () => block });
        const state: TargetState = { target: TARGET, pending: false };
        const failed: ToolOutcome = { ok: false, content: '{"error":"x"}' };
        await runWithTarget(call("set_columns"), async () => failed, builder, state);
        await runWithTarget(call("get_query"), async () => OK, builder, state);
        expect(state.target).toEqual(TARGET);
    });
});

describe("targetOf", () => {
    it("needs a node, and a table for a builder block", () => {
        expect(targetOf(null)).toBeNull();
        expect(targetOf(makeBlock({ node: null, draft: draftWith("ctd") }))).toBeNull();
        expect(targetOf(makeBlock({ draft: null }))).toBeNull();
        expect(targetOf(makeBlock({ draft: draftWith("") }))).toBeNull();
    });

    it("gives a SQL block without a table", () => {
        expect(targetOf(makeBlock({ mode: "sql" }))).toEqual({
            blockId: "b1",
            node: NODE,
            mode: "sql"
        });
    });
});
