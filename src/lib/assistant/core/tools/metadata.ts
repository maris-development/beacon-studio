import type { HostNode, StudioHost } from "../host-api";
import type { MetadataCache } from "../metadata-cache";
import { ToolError, type ToolEntry } from "../registry";
import type { JsonSchema } from "../validate";

const TABLE_PAGE = 50;
const COLUMN_PAGE = 60;
const MAX_DESCRIPTION = 200;
const DEFAULT_DATASETS = 20;
const MAX_DATASETS = 50;

const NULLABLE_STRING = { type: ["string", "null"] };
const NULLABLE_OFFSET = { type: ["integer", "null"], minimum: 0 };

function strictObject(properties: Record<string, JsonSchema>): JsonSchema {
    return {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false
    };
}

function requireNode(host: StudioHost): HostNode {
    const node = host.node();
    if (!node) {
        throw new ToolError("No Beacon node is selected. Ask the user to select a node in Studio.");
    }
    return node;
}

function cut(text: string): string {
    if (text.length <= MAX_DESCRIPTION) {
        return text;
    }
    return `${text.slice(0, MAX_DESCRIPTION - 1)}…`;
}

function wordsOf(text: string): string[] {
    return text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word !== "");
}

function searchWords(search: unknown): string[] {
    if (typeof search !== "string") {
        return [];
    }
    return wordsOf(search);
}

// A search word matches the start of a word, so "time" finds "timestamp" but not "compartiment".
function matches(words: string[], ...texts: (string | null)[]): boolean {
    const parts = texts.filter((text): text is string => text !== null).flatMap(wordsOf);
    return words.every((word) => parts.some((part) => part.startsWith(word)));
}

function offsetOf(value: unknown): number {
    if (typeof value === "number") {
        return value;
    }
    return 0;
}

function nextOffset(offset: number, pageLength: number, total: number): number | null {
    if (offset + pageLength >= total) {
        return null;
    }
    return offset + pageLength;
}

function resolveTable(tables: string[], name: string): string {
    if (tables.includes(name)) {
        return name;
    }
    const lower = name.toLowerCase();
    const found = tables.filter((table) => table.toLowerCase() === lower);
    if (found.length === 1) {
        return found[0];
    }
    throw new ToolError(`Unknown table "${name}". Call list_tables to find table names.`);
}

function withDescription<T extends object>(
    row: T,
    description: string | null,
    allowed: boolean
): T {
    if (allowed && description) {
        return { ...row, description: cut(description) };
    }
    return row;
}

/** The read-only tools that find tables, columns and datasets on the current node. */
export function metadataTools(host: StudioHost, cache: MetadataCache): ToolEntry[] {
    const listTables: ToolEntry = {
        name: "list_tables",
        description:
            "List the tables of the current Beacon node, 50 per page. search matches the start of words in the table name and description.",
        parameters: strictObject({ search: NULLABLE_STRING, offset: NULLABLE_OFFSET }),
        readOnly: true,
        async run(args, ctx) {
            const node = requireNode(host);
            const words = searchWords(args.search);
            const allowed = ctx.permissions.descriptions;
            const tables = await cache.tables(node);
            let schemas = new Map<string, { description: string | null } | null>();
            // A search reads every schema, because the topic of a table is often only in its description.
            if (allowed && words.length > 0) {
                schemas = await cache.schemas(node, tables);
            }
            const all = tables.filter((table) =>
                matches(words, table, schemas.get(table)?.description ?? null)
            );
            const offset = offsetOf(args.offset);
            const page = all.slice(offset, offset + TABLE_PAGE);
            if (allowed && words.length === 0) {
                schemas = await cache.schemas(node, page);
            }
            return {
                node: node.name,
                total: all.length,
                offset,
                next_offset: nextOffset(offset, page.length, all.length),
                tables: page.map((name) =>
                    withDescription({ name }, schemas.get(name)?.description ?? null, allowed)
                )
            };
        }
    };

    const describeTable: ToolEntry = {
        name: "describe_table",
        description:
            "Get the columns of one table: name, type and description, 60 per page. search matches the start of words in the column name or description.",
        parameters: strictObject({
            table_name: { type: "string", minLength: 1 },
            search: NULLABLE_STRING,
            offset: NULLABLE_OFFSET
        }),
        readOnly: true,
        async run(args, ctx) {
            const node = requireNode(host);
            const table = resolveTable(await cache.tables(node), String(args.table_name));
            const schema = await cache.schema(node, table);
            const allowed = ctx.permissions.descriptions;
            const words = searchWords(args.search);
            const columns = schema.columns.filter((column) => {
                if (allowed) {
                    return matches(words, column.name, column.description);
                }
                return matches(words, column.name);
            });
            const offset = offsetOf(args.offset);
            const page = columns.slice(offset, offset + COLUMN_PAGE);
            return withDescription(
                {
                    table,
                    total_columns: columns.length,
                    offset,
                    next_offset: nextOffset(offset, page.length, columns.length),
                    columns: page.map((column) =>
                        withDescription(
                            { name: column.name, type: column.type, nullable: column.nullable },
                            column.description,
                            allowed
                        )
                    )
                },
                schema.description,
                allowed
            );
        }
    };

    const listDatasets: ToolEntry = {
        name: "list_datasets",
        description:
            "List the source files of the current Beacon node. pattern is a glob on the file path, for example **/*.nc.",
        parameters: strictObject({
            pattern: NULLABLE_STRING,
            limit: { type: ["integer", "null"], minimum: 1, maximum: MAX_DATASETS }
        }),
        readOnly: true,
        async run(args) {
            const node = requireNode(host);
            let limit = DEFAULT_DATASETS;
            if (typeof args.limit === "number") {
                limit = args.limit;
            }
            let pattern: string | null = null;
            if (typeof args.pattern === "string" && args.pattern.trim() !== "") {
                pattern = args.pattern.trim();
            }
            const datasets = await host.datasets(node, { pattern, limit });
            return { datasets: datasets.slice(0, limit), limit };
        }
    };

    return [listTables, describeTable, listDatasets];
}
