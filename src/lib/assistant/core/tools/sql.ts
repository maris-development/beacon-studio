import type { Message } from "@/i18n";
import { hasRowFilter, readOnlyReason } from "@/sql/guard";
import type { BuilderBlock, BuilderHost } from "../host-api";
import { ToolError, type ToolEntry } from "../registry";
import type { AssistantPermissions } from "../types";
import { requirePage, requireWorkbench, strictObject } from "./common";

const MAX_SQL_LENGTH = 20000;

/** The model gets the guard key, plus its values when the reason has them. */
export function guardReasonText(reason: Message): string {
    if (reason.values && Object.keys(reason.values).length > 0) {
        return `${reason.key} ${JSON.stringify(reason.values)}`;
    }
    return reason.key;
}

function nodeName(block: BuilderBlock): string | null {
    if (!block.node) {
        return null;
    }
    return block.node.name;
}

/** The read tool for the SQL of the active block, on every page with a block. */
export function sqlReadTools(builder: BuilderHost): ToolEntry[] {
    const getSql: ToolEntry = {
        name: "get_sql",
        description:
            "Read the SQL text of the active SQL block. For a builder block, call get_query_sql.",
        parameters: strictObject({}),
        readOnly: true,
        async run() {
            requirePage(builder);
            const block = builder.block();
            if (!block) {
                throw new ToolError("No query block is open.");
            }
            if (block.mode !== "sql") {
                throw new ToolError(
                    "get_sql reads a SQL block. This block is a builder block. Call get_query_sql."
                );
            }
            return { node: nodeName(block), block: block.name, mode: "sql", sql: block.sql };
        }
    };
    return [getSql];
}

/** The tool that writes the SQL of a Data Explorer SQL block. */
export function sqlTools(builder: BuilderHost, permissions: AssistantPermissions): ToolEntry[] {
    const setSql: ToolEntry = {
        name: "set_sql",
        description:
            "Write one read-only SQL statement into a SQL block. Use SELECT, WITH or VALUES only. Quote names with double quotes. A builder block stays as it is: Studio makes a new SQL block. The user clicks Run. Use only functions that list_functions gives.",
        parameters: strictObject({ sql: { type: "string", minLength: 1 } }),
        readOnly: false,
        async run(args, ctx) {
            requireWorkbench(builder);
            // The user can turn the permission off during a turn.
            if (!ctx.permissions.sql) {
                throw new ToolError("Writing SQL is off in the assistant settings.");
            }
            const sql = String(args.sql);
            if (sql.length > MAX_SQL_LENGTH) {
                throw new ToolError(`The SQL is longer than ${MAX_SQL_LENGTH} characters.`);
            }
            const reason = readOnlyReason(sql);
            if (reason) {
                throw new ToolError(`Studio refused the SQL: ${guardReasonText(reason)}.`);
            }
            const active = builder.block();
            let written: BuilderBlock;
            let created = false;
            if (active && active.mode === "sql") {
                written = builder.writeSql(active.id, sql);
            } else {
                written = builder.addSqlBlock(sql);
                created = true;
            }
            const result: Record<string, unknown> = {
                node: nodeName(written),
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

    const tools: ToolEntry[] = [];
    if (permissions.sql) {
        tools.push(setSql);
    }
    return tools;
}
