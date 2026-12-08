import type { BuilderHost } from "../host-api";
import { ToolError } from "../tool-contract";
import type { ColumnInfo } from "../table-schema";
import type { JsonSchema } from "../validate";

export const PAGE_ERROR = "Open the Data Explorer (/queries/workbench) to change the query.";

export function pageErrorView(view: "chart" | "map"): string {
    return `Open the ${view} view first: call show_view.`;
}

export const INCOMPLETE_ERROR =
    "The query is not complete. Select a table and at least one column.";

export const SQL_BLOCK_ERROR =
    "The active block is a SQL block. Use set_sql to change its SQL, or call set_table to start a builder query.";

export const NO_NODE_ERROR = "No Beacon node is selected. Ask the user to select a node in Studio.";

export const NO_TABLE_ERROR = "No table is selected. Call set_table first.";

export function strictObject(properties: Record<string, JsonSchema>): JsonSchema {
    return {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false
    };
}

export function resolveColumn(columns: ColumnInfo[], table: string, name: string): ColumnInfo {
    let found = columns.find((column) => column.name === name);
    if (!found) {
        const lower = name.toLowerCase();
        const matches = columns.filter((column) => column.name.toLowerCase() === lower);
        if (matches.length === 1) {
            found = matches[0];
        }
    }
    if (!found) {
        throw new ToolError(
            `Unknown column "${name}" in table "${table}". Call describe_table to see the columns.`
        );
    }
    return found;
}

export function requireWorkbench(builder: BuilderHost): void {
    if (builder.page() !== "workbench") {
        throw new ToolError(PAGE_ERROR);
    }
}

export function requirePage(builder: BuilderHost): void {
    if (!builder.page()) {
        throw new ToolError("Open a Studio page first.");
    }
}
