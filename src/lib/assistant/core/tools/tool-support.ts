import type { BuilderBlock, BuilderHost } from "../host-api";
import type { ColumnInfo } from "../table-schema";
import { INCOMPLETE_ERROR, NO_PAGE_ERROR, PAGE_ERROR } from "../tool-errors";
import { ToolError } from "../tool-contract";
import type { JsonSchema } from "../validate";

export function strictObject(properties: Record<string, JsonSchema>): JsonSchema {
    return {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false
    };
}

/** The exact name, else the one match in another case, else null. */
export function matchName(names: string[], name: string): string | null {
    const exact = names.find((item) => item === name);
    if (exact !== undefined) {
        return exact;
    }
    const lower = name.toLowerCase();
    const matches = names.filter((item) => item.toLowerCase() === lower);
    if (matches.length === 1) {
        return matches[0];
    }
    return null;
}

export function resolveColumn(columns: ColumnInfo[], table: string, name: string): ColumnInfo {
    const matched = matchName(
        columns.map((column) => column.name),
        name
    );
    const found = columns.find((column) => column.name === matched);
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
        throw new ToolError(NO_PAGE_ERROR);
    }
}

/** What an approval card shows for the active block. Throws when the query is incomplete or Studio blocks the run. */
export function approvalBasis(
    builder: BuilderHost,
    block: BuilderBlock
): { statement: string; json: string | null; node: string } {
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
    return { statement, json, node: block.node?.name ?? "" };
}
