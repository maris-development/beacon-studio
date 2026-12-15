import type { Message } from "@/i18n";
import type { AssistantPermissions } from "./tool-contract";

export const PAGE_ERROR = "Open the Data Explorer (/queries/workbench) to change the query.";

export const NO_PAGE_ERROR = "Open a Studio page first.";

export const NO_BLOCK_ERROR = "No query block is open.";

export const NODE_GONE_ERROR = "The node is no longer in Studio.";

export function pageErrorView(view: "chart" | "map"): string {
    return `Open the ${view} view first: call show_view.`;
}

export const INCOMPLETE_ERROR =
    "The query is not complete. Select a table and at least one column.";

export const SQL_BLOCK_ERROR =
    "The active block is a SQL block. Use set_sql to change its SQL, or call set_table to start a builder query.";

export const NO_NODE_ERROR = "No Beacon node is selected. Ask the user to select a node in Studio.";

export const NO_TABLE_ERROR = "No table is selected. Call set_table first.";

export const CHANGED_ERROR = "The active block changed. Call get_query again.";

/** The text for a call to a tool whose permission is off. */
export const PERMISSION_ERRORS: Partial<Record<keyof AssistantPermissions, string>> = {
    count: "Counting rows is off in the assistant settings.",
    statistics: "Column statistics are off in the assistant settings.",
    sql: "Writing SQL is off in the assistant settings."
};

export function permissionError(permission: keyof AssistantPermissions): string {
    return PERMISSION_ERRORS[permission] ?? "This tool is off in the assistant settings.";
}

/** The model gets the guard key, plus its values when the reason has them. */
export function guardReasonText(reason: Message): string {
    if (reason.values && Object.keys(reason.values).length > 0) {
        return `${reason.key} ${JSON.stringify(reason.values)}`;
    }
    return reason.key;
}
