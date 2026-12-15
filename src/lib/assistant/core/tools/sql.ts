import { hasRowFilter, readOnlyReason } from "@/sql/guard";
import type { BuilderBlock, BuilderHost, HostNode, StudioHost } from "../host-api";
import { ToolError, type ToolEntry } from "../tool-contract";
import { NO_BLOCK_ERROR, guardReasonText } from "../tool-errors";
import { NODE_PARAM, pickNode } from "./nodes";
import { TITLE_PARAM, requirePage, requireWorkbench, strictObject, titleOf } from "./tool-support";

const MAX_SQL_LENGTH = 20000;

// No asked node keeps the block. Studio's URL rule compares the two nodes.
function isSameNode(host: StudioHost, blockNode: HostNode | null, asked: HostNode | null): boolean {
    if (!asked) {
        return true;
    }
    if (!blockNode) {
        return false;
    }
    return host.nodeByUrl(blockNode.url)?.url === asked.url;
}

/** The read tool for the SQL of the active block, on every page with a block. */
export function sqlReadTools(builder: BuilderHost): ToolEntry[] {
    const getSql: ToolEntry = {
        name: "get_sql",
        description:
            "Read the SQL text of the active SQL block. For a builder block, call get_query_sql.",
        parameters: strictObject({}),
        async run() {
            requirePage(builder);
            const block = builder.block();
            if (!block) {
                throw new ToolError(NO_BLOCK_ERROR);
            }
            if (block.mode !== "sql") {
                throw new ToolError(
                    "get_sql reads a SQL block. This block is a builder block. Call get_query_sql."
                );
            }
            return {
                node: block.node?.name ?? null,
                block: block.name,
                mode: "sql",
                sql: block.sql
            };
        }
    };
    return [getSql];
}

/** The tool that writes the SQL of a Data Explorer SQL block. */
export function sqlTools(host: StudioHost, builder: BuilderHost): ToolEntry[] {
    const setSql: ToolEntry = {
        name: "set_sql",
        description:
            "Write one read-only SQL statement into a SQL block. Use SELECT, WITH or VALUES only. Quote names with double quotes. Pass the node of the tables in the SQL. A builder block or a SQL block on another node stays as it is: Studio makes a new SQL block. Then call show_view to run it. Use only functions that list_functions gives.",
        parameters: strictObject({
            sql: { type: "string", minLength: 1 },
            node: NODE_PARAM,
            title: TITLE_PARAM
        }),
        permission: "sql",
        async run(args) {
            requireWorkbench(builder);
            const sql = String(args.sql);
            if (sql.length > MAX_SQL_LENGTH) {
                throw new ToolError(`The SQL is longer than ${MAX_SQL_LENGTH} characters.`);
            }
            const reason = readOnlyReason(sql);
            if (reason) {
                throw new ToolError(`Studio refused the SQL: ${guardReasonText(reason)}.`);
            }
            let node: HostNode | null = null;
            if (args.node !== null) {
                node = pickNode(host, args.node);
            }
            const active = builder.block();
            let written: BuilderBlock;
            let created = false;
            if (active && active.mode === "sql" && isSameNode(host, active.node, node)) {
                written = builder.writeSql(active.id, sql);
            } else {
                written = builder.addSqlBlock(sql, node, titleOf(args.title));
                created = true;
            }
            const result: Record<string, unknown> = {
                node: written.node?.name ?? null,
                block: written.name,
                mode: "sql",
                sql: written.sql,
                created,
                needs_filter: builder.requireFilter() && !hasRowFilter(sql)
            };
            if (result.needs_filter) {
                result.note =
                    "Run is blocked: the user setting needs a WHERE or LIMIT. Add a LIMIT, or tell the user.";
            }
            return result;
        }
    };
    return [setSql];
}
