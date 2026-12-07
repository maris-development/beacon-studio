import type { BuilderHost } from "../host-api";
import { ToolError } from "../registry";
import type { JsonSchema } from "../validate";

export const PAGE_ERROR = "Open the Data Explorer (/queries/workbench) to change the query.";

export const INCOMPLETE_ERROR =
    "The query is not complete. Select a table and at least one column.";

export function strictObject(properties: Record<string, JsonSchema>): JsonSchema {
    return {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false
    };
}

export function requireWorkbench(builder: BuilderHost): void {
    if (builder.page() !== "workbench") {
        throw new ToolError(PAGE_ERROR);
    }
}
