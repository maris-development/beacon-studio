import { fnSignature } from "@/sql/completion";
import { quoteIdent } from "@/sql/identifiers";
import type { StudioHost } from "../host-api";
import type { MetadataCache } from "../metadata-cache";
import { DENIED_ERROR, ToolError, type ApprovalRequest, type ToolEntry } from "../registry";
import { modelRows } from "../summarise";
import type { ColumnInfo } from "../table-schema";
import type { JsonSchema } from "../validate";
import { resolveColumn } from "./common";
import { NODE_PARAM, pickNode } from "./nodes";

const TABLE_PAGE = 50;
const COLUMN_PAGE = 60;
const MATCH_PAGE = 50;
const FUNCTION_PAGE = 50;
const MAX_TYPES = 10;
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

export function resolveTable(tables: string[], name: string): string {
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

function columnMatches(words: string[], column: ColumnInfo, allowed: boolean): boolean {
    if (allowed) {
        return matches(words, column.name, column.description);
    }
    return matches(words, column.name);
}

function typePrefixes(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item !== "");
}

function typeMatches(prefixes: string[], type: string): boolean {
    if (prefixes.length === 0) {
        return true;
    }
    const lower = type.toLowerCase();
    return prefixes.some((prefix) => lower.startsWith(prefix));
}

function columnRow(column: ColumnInfo, allowed: boolean): object {
    return withDescription(
        { name: column.name, type: column.type, nullable: column.nullable },
        column.description,
        allowed
    );
}

/** The read-only tools that find tables, columns and datasets on a node. */
export function metadataTools(host: StudioHost, cache: MetadataCache): ToolEntry[] {
    const listTables: ToolEntry = {
        name: "list_tables",
        description:
            "List the tables of a Beacon node, 50 per page. search matches the start of words in the table name and description.",
        parameters: strictObject({
            node: NODE_PARAM,
            search: NULLABLE_STRING,
            offset: NULLABLE_OFFSET
        }),
        readOnly: true,
        async run(args, ctx) {
            const node = pickNode(host, args.node);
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
            node: NODE_PARAM,
            table_name: { type: "string", minLength: 1 },
            search: NULLABLE_STRING,
            offset: NULLABLE_OFFSET
        }),
        readOnly: true,
        async run(args, ctx) {
            const node = pickNode(host, args.node);
            const table = resolveTable(await cache.tables(node), String(args.table_name));
            const schema = await cache.schema(node, table);
            const allowed = ctx.permissions.descriptions;
            const words = searchWords(args.search);
            const columns = schema.columns.filter((column) =>
                columnMatches(words, column, allowed)
            );
            const offset = offsetOf(args.offset);
            const page = columns.slice(offset, offset + COLUMN_PAGE);
            return withDescription(
                {
                    node: node.name,
                    table,
                    total_columns: columns.length,
                    offset,
                    next_offset: nextOffset(offset, page.length, columns.length),
                    columns: page.map((column) => columnRow(column, allowed))
                },
                schema.description,
                allowed
            );
        }
    };

    const listDatasets: ToolEntry = {
        name: "list_datasets",
        description:
            "List the source files of a Beacon node. pattern is a glob on the file path, for example **/*.nc.",
        parameters: strictObject({
            node: NODE_PARAM,
            pattern: NULLABLE_STRING,
            limit: { type: ["integer", "null"], minimum: 1, maximum: MAX_DATASETS }
        }),
        readOnly: true,
        async run(args) {
            const node = pickNode(host, args.node);
            let limit = DEFAULT_DATASETS;
            if (typeof args.limit === "number") {
                limit = args.limit;
            }
            let pattern: string | null = null;
            if (typeof args.pattern === "string" && args.pattern.trim() !== "") {
                pattern = args.pattern.trim();
            }
            const datasets = await host.datasets(node, { pattern, limit });
            return { node: node.name, datasets: datasets.slice(0, limit), limit };
        }
    };

    const searchColumns: ToolEntry = {
        name: "search_columns",
        description:
            'Find columns in all tables of a Beacon node, 50 per page. search matches the start of words in the column name or description. types matches the start of the column type. Give search, types or both. With both, a column must match both. Column names can be in any language, so find time or date columns with types ["Timestamp", "Date"] and no search.',
        parameters: strictObject({
            node: NODE_PARAM,
            search: NULLABLE_STRING,
            types: { type: ["array", "null"], items: { type: "string" }, maxItems: MAX_TYPES },
            offset: NULLABLE_OFFSET
        }),
        readOnly: true,
        async run(args, ctx) {
            const node = pickNode(host, args.node);
            const words = searchWords(args.search);
            const types = typePrefixes(args.types);
            if (words.length === 0 && types.length === 0) {
                throw new ToolError("Give search, types or both.");
            }
            const allowed = ctx.permissions.descriptions;
            const tables = await cache.tables(node);
            const schemas = await cache.schemas(node, tables);
            const found: { table: string; column: ColumnInfo }[] = [];
            const unreadable: string[] = [];
            for (const table of tables) {
                const schema = schemas.get(table);
                if (!schema) {
                    unreadable.push(table);
                    continue;
                }
                for (const column of schema.columns) {
                    if (columnMatches(words, column, allowed) && typeMatches(types, column.type)) {
                        found.push({ table, column });
                    }
                }
            }
            const offset = offsetOf(args.offset);
            const page = found.slice(offset, offset + MATCH_PAGE);
            const groups: { table: string; columns: object[] }[] = [];
            for (const { table, column } of page) {
                let group = groups[groups.length - 1];
                if (!group || group.table !== table) {
                    group = { table, columns: [] };
                    groups.push(group);
                }
                group.columns.push(columnRow(column, allowed));
            }
            return {
                node: node.name,
                total_matches: found.length,
                total_tables: new Set(found.map((match) => match.table)).size,
                offset,
                next_offset: nextOffset(offset, page.length, found.length),
                unreadable_tables: unreadable,
                tables: groups
            };
        }
    };

    const listFunctions: ToolEntry = {
        name: "list_functions",
        description:
            'List the SQL functions that the Beacon node allows, with their signatures. Use search to find a function, for example search "year" or "date". Use only these functions in SQL.',
        parameters: strictObject({
            node: NODE_PARAM,
            search: NULLABLE_STRING,
            offset: NULLABLE_OFFSET
        }),
        readOnly: true,
        async run(args) {
            const node = pickNode(host, args.node);
            const words = searchWords(args.search);
            const functions = await cache.functions(node);
            const all = functions
                .filter((fn) => matches(words, fn.name, fn.description ?? null))
                .sort((a, b) => a.name.localeCompare(b.name));
            const offset = offsetOf(args.offset);
            const page = all.slice(offset, offset + FUNCTION_PAGE);
            return {
                node: node.name,
                total: all.length,
                offset,
                next_offset: nextOffset(offset, page.length, all.length),
                functions: page.map((fn) =>
                    withDescription({ signature: fnSignature(fn) }, fn.description ?? null, true)
                )
            };
        }
    };

    return [listTables, describeTable, searchColumns, listDatasets, listFunctions];
}

const TOP_VALUES = 20;

function statementsFor(table: string, column: string): string[] {
    const t = quoteIdent(table);
    const c = quoteIdent(column);
    return [
        `SELECT MIN(${c}) AS min, MAX(${c}) AS max, COUNT(*) - COUNT(${c}) AS nulls, COUNT(DISTINCT ${c}) AS distinct_count FROM ${t}`,
        `SELECT ${c} AS value, COUNT(*) AS count FROM ${t} GROUP BY ${c} ORDER BY count DESC LIMIT ${TOP_VALUES}`
    ];
}

/** The tool that reads the value statistics of one column after the user approves. */
export function columnValuesTools(host: StudioHost, cache: MetadataCache): ToolEntry[] {
    const getColumnValues: ToolEntry = {
        name: "get_column_values",
        description:
            "Read the min, max, null count and the 20 most common values of one column. The user must approve each run. Only with column statistics allowed.",
        parameters: strictObject({
            node: NODE_PARAM,
            table_name: { type: "string", minLength: 1 },
            column: { type: "string", minLength: 1 }
        }),
        readOnly: true,
        async run(args, ctx) {
            // The user can turn the permission off during a turn.
            if (!ctx.permissions.statistics) {
                throw new ToolError("Column statistics are off in the assistant settings.");
            }
            const node = pickNode(host, args.node);
            const table = resolveTable(await cache.tables(node), String(args.table_name));
            const schema = await cache.schema(node, table);
            const column = resolveColumn(schema.columns, table, String(args.column));
            const statements = statementsFor(table, column.name);
            const request: ApprovalRequest = {
                kind: "columnValues",
                node: node.name,
                statements,
                json: null
            };
            if (!(await ctx.approve(request))) {
                throw new ToolError(DENIED_ERROR);
            }
            const stats = await host.runSql(node, statements[0], ctx.signal);
            const top = await host.runSql(node, statements[1], ctx.signal);
            const summary = modelRows(stats.rows, 1, stats.columns, stats.kinds)[0] ?? {};
            return {
                node: node.name,
                table,
                column: column.name,
                min: summary.min ?? null,
                max: summary.max ?? null,
                nulls: summary.nulls ?? null,
                distinct_count: summary.distinct_count ?? null,
                values: modelRows(top.rows, TOP_VALUES, top.columns, top.kinds).map((row) => ({
                    value: row.value,
                    count: row.count
                }))
            };
        }
    };
    return [getColumnValues];
}
