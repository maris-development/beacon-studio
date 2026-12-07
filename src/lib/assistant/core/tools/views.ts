import type { BuilderHost, ViewId } from "../host-api";
import { DENIED_ERROR, ToolError, type ApprovalRequest, type ToolEntry } from "../registry";
import { INCOMPLETE_ERROR, strictObject } from "./common";

const CHANGED_ERROR = "The active block changed. Call get_query again.";

/** The tools that open a result view of the active block. */
export function viewTools(builder: BuilderHost): ToolEntry[] {
    const showView: ToolEntry = {
        name: "show_view",
        description:
            "Open the map, table or chart view of the active query. The user must approve it, and Studio runs the full query on that page. You get no rows from it. set_chart and set_map_view work only on their own page.",
        parameters: strictObject({ view: { type: "string", enum: ["map", "table", "chart"] } }),
        readOnly: true,
        async run(args, ctx) {
            const view = args.view as ViewId;
            const page = builder.page();
            if (!page) {
                throw new ToolError("Open a Studio page first.");
            }
            if (page === view) {
                return { view, opened: false, note: "The view is already open." };
            }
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
                kind: "view",
                view,
                node,
                statements: [statement],
                json
            };
            if (!(await ctx.approve(request))) {
                throw new ToolError(DENIED_ERROR);
            }
            // The user can change the block while the card is open.
            const current = builder.block();
            if (!current || current.id !== block.id || builder.runReason(block.id) !== reason) {
                throw new ToolError(CHANGED_ERROR);
            }
            await builder.openView(view);
            return {
                view,
                opened: true,
                block: block.name,
                note: "Studio runs the query on that page. You get no rows from it."
            };
        }
    };
    return [showView];
}
