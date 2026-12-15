import type { ToolCall, ToolOutcome } from "./chat-protocol";
import type { BuilderBlock, BuilderHost, HostNode } from "./host-api";
import { ToolError } from "./tool-contract";

/** The block that the last block tool of a chat used. A continued chat goes back to it. */
export type ChatTarget =
    | { blockId: string; node: HostNode; mode: "builder"; table: string }
    | { blockId: string; node: HostNode; mode: "sql" };

/** The tools that write the active block. A success moves the target to that block. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
    "set_table",
    "set_columns",
    "set_column_filters",
    "set_time_range",
    "set_area",
    "set_sql"
]);

/** The tools that read or write the active block. */
export const BLOCK_TOOLS: ReadonlySet<string> = new Set([
    "get_query",
    "get_query_sql",
    "get_sql",
    "count_rows",
    "preview_query",
    "show_view",
    ...WRITE_TOOLS
]);

/** `pending`: the chat was continued, and no block tool has gone back to its block yet. */
export interface TargetState {
    target: ChatTarget | null;
    pending: boolean;
}

export function targetOf(block: BuilderBlock | null): ChatTarget | null {
    if (!block?.node) {
        return null;
    }
    if (block.mode === "sql") {
        return { blockId: block.id, node: block.node, mode: "sql" };
    }
    const table = block.draft?.tableName ?? "";
    if (table === "") {
        return null;
    }
    return { blockId: block.id, node: block.node, mode: "builder", table };
}

function errorOutcome(message: string): ToolOutcome {
    return { ok: false, content: JSON.stringify({ error: message }) };
}

/** Runs one tool call for a chat: goes back to the block of a continued chat first, and follows the block it writes. */
export async function runWithTarget(
    call: ToolCall,
    run: () => Promise<ToolOutcome>,
    builder: BuilderHost,
    state: TargetState
): Promise<ToolOutcome> {
    if (
        state.pending &&
        state.target &&
        BLOCK_TOOLS.has(call.name) &&
        builder.page() === "workbench"
    ) {
        try {
            await builder.targetBlock(state.target);
        } catch (error) {
            if (error instanceof ToolError) {
                return errorOutcome(error.message);
            }
            throw error;
        }
        state.pending = false;
    }
    const outcome = await run();
    if (outcome.ok && WRITE_TOOLS.has(call.name)) {
        state.target = targetOf(builder.block()) ?? state.target;
    }
    return outcome;
}
