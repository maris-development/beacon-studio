import type { BuilderHost } from "../host-api";
import { DENIED_ERROR, ToolError, type ApprovalRequest, type ToolEntry } from "../tool-contract";
import { NO_BLOCK_ERROR } from "../tool-errors";
import { MODEL_ROW_LIMIT, modelRows, summariseColumns } from "../summarise";
import { approvalBasis, requireWorkbench, strictObject } from "./tool-support";

/** The tool that runs a user-approved preview of the active query. */
export function previewTools(builder: BuilderHost): ToolEntry[] {
    const previewQuery: ToolEntry = {
        name: "preview_query",
        description:
            "Run a preview of the active query on its node: at most 100 rows, at most 30 seconds. The user must approve each run. You get the row count and the column names, plus column statistics and up to 20 rows when the user allows it.",
        parameters: strictObject({}),
        async run(_args, ctx) {
            requireWorkbench(builder);
            const block = builder.block();
            if (!block) {
                throw new ToolError(NO_BLOCK_ERROR);
            }
            const { statement, json, node } = approvalBasis(builder, block);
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
