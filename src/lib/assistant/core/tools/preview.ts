import type { BuilderHost } from "../host-api";
import { DENIED_ERROR, ToolError, type ApprovalRequest, type ToolEntry } from "../registry";
import { MODEL_ROW_LIMIT, modelRows, summariseColumns } from "../summarise";
import { INCOMPLETE_ERROR, requireWorkbench, strictObject } from "./common";

/** The tool that runs a user-approved preview of the active query. */
export function previewTools(builder: BuilderHost): ToolEntry[] {
    const previewQuery: ToolEntry = {
        name: "preview_query",
        description:
            "Run a preview of the active query on its node: at most 100 rows, at most 30 seconds. The user must approve each run. You get the row count and the column names, plus column statistics and up to 20 rows when the user allows it.",
        parameters: strictObject({}),
        readOnly: true,
        async run(_args, ctx) {
            requireWorkbench(builder);
            const block = builder.block();
            if (!block) {
                throw new ToolError("No query block is open.");
            }
            let statement = block.sql;
            let json: string | null = null;
            if (block.mode !== "sql") {
                if (!block.compiled) {
                    throw new ToolError(INCOMPLETE_ERROR);
                }
                statement = builder.querySql(block.compiled);
                json = JSON.stringify(block.compiled, null, 2);
            }
            const reason = builder.runReason(block.id);
            if (reason) {
                throw new ToolError(reason);
            }
            let node = "";
            if (block.node) {
                node = block.node.name;
            }
            const request: ApprovalRequest = {
                kind: "preview",
                node,
                statements: [statement],
                json
            };
            if (!(await ctx.approve(request))) {
                throw new ToolError(DENIED_ERROR);
            }
            const preview = await builder.preview(block.id, ctx.signal);
            const result: Record<string, unknown> = {
                row_count: preview.rows.length,
                truncated: preview.truncated,
                columns: preview.columns
            };
            // The user can change the permissions while the preview runs.
            if (ctx.permissions.statistics) {
                result.summaries = summariseColumns(preview.columns, preview.rows, preview.kinds);
            }
            if (ctx.permissions.rows) {
                result.rows = modelRows(
                    preview.rows,
                    MODEL_ROW_LIMIT,
                    preview.columns,
                    preview.kinds
                );
            }
            return result;
        }
    };
    return [previewQuery];
}
