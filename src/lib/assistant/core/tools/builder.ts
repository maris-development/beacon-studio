import { dataTypeToString } from "@/beacon-api/data-type";
import type { CompiledQuery } from "@/beacon-api/types";
import { resolveCoordinateColumns, ringBounds, type CoordinatePair } from "@/geo/spatial-selection";
import { compileDraft, type QueryDraft } from "@/query/draft";
import {
    withBox,
    withColumnFilters,
    withColumns,
    withTimeRange,
    describeFilter,
    type EditResult,
    type FilterInput,
    type FilterOp
} from "../draft-edits";
import type { BuilderBlock, BuilderHost, HostNode, StudioHost } from "../host-api";
import type { MetadataCache } from "../metadata-cache";
import { ToolError, type ToolEntry } from "../registry";
import type { ColumnInfo } from "../table-schema";
import type { AssistantPermissions } from "../types";
import {
    INCOMPLETE_ERROR,
    NO_NODE_ERROR,
    NO_TABLE_ERROR,
    requirePage,
    requireWorkbench,
    resolveColumn,
    SQL_BLOCK_ERROR,
    strictObject
} from "./common";
import { columnValuesTools, metadataTools, resolveTable } from "./metadata";
import { NODE_PARAM, nodeTools, pickNode } from "./nodes";
import { previewTools } from "./preview";
import { sqlReadTools, sqlTools } from "./sql";
import { viewTools } from "./views";

const MAX_COLUMNS = 100;
const MAX_FILTERS = 10;

const FILTER_OPS: FilterOp[] = [
    "between",
    "gt",
    "gte",
    "lt",
    "lte",
    "eq",
    "neq",
    "is_null",
    "is_not_null"
];

const NULLABLE_VALUE = { type: ["string", "number", "null"] };
const NULLABLE_STRING = { type: ["string", "null"] };

export { INCOMPLETE_ERROR };

function nodeName(node: HostNode | null): string | null {
    if (!node) {
        return null;
    }
    return node.name;
}

// The state of one block, as `get_query` and every write tool give it.
function describeQuery(
    block: BuilderBlock,
    draft: QueryDraft | null,
    pair: CoordinatePair | null,
    compiled: CompiledQuery | null
): object {
    const node = nodeName(block.node);
    if (block.mode === "sql") {
        return { node, block: block.name, mode: "sql" };
    }
    if (!draft) {
        return { node, block: block.name, mode: "builder", table: null, pending: true };
    }
    const names = draft.selectedFields.map((field) => field.name);
    let table: string | null = null;
    if (draft.tableName !== "") {
        table = draft.tableName;
    }
    let area: object | null = null;
    const bounds = ringBounds(draft.spatialFilter?.ring ?? []);
    if (bounds) {
        // An east value above 180 is a box over the antimeridian.
        let east = bounds.maxLon;
        if (east > 180) {
            east -= 360;
        }
        area = { west: bounds.minLon, south: bounds.minLat, east, north: bounds.maxLat };
    }
    return {
        node,
        block: block.name,
        mode: "builder",
        table,
        columns: draft.selectedFields.map((field) => ({
            name: field.name,
            type: dataTypeToString(field.type),
            filters: field.selected_filters.map((filter) => describeFilter(filter.filter_value))
        })),
        area,
        coordinate_columns: resolveCoordinateColumns(pair, names),
        complete: compileDraft(draft, pair) !== null,
        compiled
    };
}

interface Target {
    block: BuilderBlock;
    node: HostNode;
    draft: QueryDraft;
}

async function writeTarget(builder: BuilderHost): Promise<{ block: BuilderBlock; node: HostNode }> {
    requireWorkbench(builder);
    const block = await builder.builderBlock();
    if (block.mode === "sql") {
        throw new ToolError(SQL_BLOCK_ERROR);
    }
    if (!block.node) {
        throw new ToolError(NO_NODE_ERROR);
    }
    return { block, node: block.node };
}

async function tableTarget(builder: BuilderHost): Promise<Target> {
    const { block, node } = await writeTarget(builder);
    if (!block.draft || block.draft.tableName === "") {
        throw new ToolError(NO_TABLE_ERROR);
    }
    return { block, node, draft: block.draft };
}

async function columnsOf(cache: MetadataCache, target: Target): Promise<ColumnInfo[]> {
    const schema = await cache.schema(target.node, target.draft.tableName);
    return schema.columns;
}

function editedDraft(result: EditResult): QueryDraft {
    // The project has no strict mode, so "in" narrows the result, not "ok".
    if ("error" in result) {
        throw new ToolError(String(result.error));
    }
    return result.draft;
}

function readFilters(value: unknown): FilterInput[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.map((item) => {
        const row = item as Partial<FilterInput>;
        return {
            op: row.op as FilterOp,
            value: row.value ?? null,
            min: row.min ?? null,
            max: row.max ?? null
        };
    });
}

function readText(value: unknown): string | null {
    if (typeof value === "string" && value !== "") {
        return value;
    }
    return null;
}

/** The tools that read the query of the active block, on every page with a block. */
export function queryReadTools(builder: BuilderHost): ToolEntry[] {
    const getQuery: ToolEntry = {
        name: "get_query",
        description:
            "Read the query of the active block in the Data Explorer: node, table, columns, filters and area.",
        parameters: strictObject({}),
        readOnly: true,
        async run() {
            requirePage(builder);
            const block = builder.block();
            if (!block) {
                return { node: null, block: null, mode: "builder", table: null, pending: true };
            }
            return describeQuery(block, block.draft, block.coordinateColumns, block.compiled);
        }
    };

    const getQuerySql: ToolEntry = {
        name: "get_query_sql",
        description: "Read the SQL of the active builder query, as the Code view shows it.",
        parameters: strictObject({}),
        readOnly: true,
        async run() {
            requirePage(builder);
            const block = builder.block();
            if (block?.mode === "sql") {
                throw new ToolError(
                    "get_query_sql reads a builder block. This block is a SQL block."
                );
            }
            if (!block?.compiled) {
                throw new ToolError(INCOMPLETE_ERROR);
            }
            return { sql: builder.querySql(block.compiled) };
        }
    };

    return [getQuery, getQuerySql];
}

/** The tools that count rows and edit the query of the active Data Explorer block. */
export function builderTools(
    host: StudioHost,
    builder: BuilderHost,
    cache: MetadataCache,
    permissions: AssistantPermissions
): ToolEntry[] {
    // The block that the tool read is old after a write, so read the compiled query again.
    const describeWritten = (
        block: BuilderBlock,
        draft: QueryDraft,
        pair: CoordinatePair | null
    ): object => describeQuery(block, draft, pair, builder.block()?.compiled ?? null);

    const countRows: ToolEntry = {
        name: "count_rows",
        description:
            "Count the rows of the active builder query with its filters and area. Returns count and seconds. Use it to check a filter before the user clicks Run.",
        parameters: strictObject({}),
        readOnly: true,
        async run(_args, ctx) {
            // The user can turn the permission off during a turn.
            if (!ctx.permissions.count) {
                throw new ToolError("Counting rows is off in the assistant settings.");
            }
            requireWorkbench(builder);
            const block = builder.block();
            if (block?.mode === "sql") {
                throw new ToolError(
                    "count_rows counts a builder block. This block is a SQL block."
                );
            }
            if (!block?.compiled) {
                throw new ToolError(INCOMPLETE_ERROR);
            }
            const { count, seconds } = await builder.countRows(block.id, ctx.signal);
            return { count, seconds };
        }
    };

    const setTable: ToolEntry = {
        name: "set_table",
        description:
            "Select the table of the active query. This removes the columns, filters and area. A SQL block or another node keeps its block: Studio starts a new block.",
        parameters: strictObject({
            table_name: { type: "string", minLength: 1 },
            node: NODE_PARAM
        }),
        readOnly: false,
        async run(args) {
            requireWorkbench(builder);
            let node: HostNode | null = null;
            if (args.node !== null) {
                node = pickNode(host, args.node);
            }
            const block = await builder.tableBlock(node);
            if (!block.node) {
                throw new ToolError(NO_NODE_ERROR);
            }
            const table = resolveTable(await cache.tables(block.node), String(args.table_name));
            const picked = builder.pickTable(block.id, table);
            return describeQuery(picked, picked.draft, picked.coordinateColumns, picked.compiled);
        }
    };

    const setColumns: ToolEntry = {
        name: "set_columns",
        description:
            "Select the columns of the active query, in this order. A kept column keeps its filters.",
        parameters: strictObject({
            columns: { type: "array", items: { type: "string" }, maxItems: MAX_COLUMNS }
        }),
        readOnly: false,
        async run(args) {
            const target = await tableTarget(builder);
            const names = (args.columns as unknown[]).map(String);
            if (names.length === 0) {
                throw new ToolError("Give at least one column.");
            }
            const columns = await columnsOf(cache, target);
            const table = target.draft.tableName;
            const resolved: ColumnInfo[] = [];
            for (const name of names) {
                const column = resolveColumn(columns, table, name);
                if (!resolved.includes(column)) {
                    resolved.push(column);
                }
            }
            const draft = withColumns(target.draft, resolved);
            builder.writeDraft(target.block.id, draft);
            return describeWritten(target.block, draft, target.block.coordinateColumns);
        }
    };

    const setColumnFilters: ToolEntry = {
        name: "set_column_filters",
        description:
            "Replace the filters of one column. op is between, gt, gte, lt, lte, eq, neq, is_null or is_not_null. between uses min and max, the others use value. Several filters on one column are AND-joined. Use one filter per column. Use between for a range. Adds the column when it is not selected.",
        parameters: strictObject({
            column: { type: "string", minLength: 1 },
            filters: {
                type: "array",
                items: strictObject({
                    op: { type: "string", enum: FILTER_OPS },
                    value: NULLABLE_VALUE,
                    min: NULLABLE_VALUE,
                    max: NULLABLE_VALUE
                }),
                maxItems: MAX_FILTERS
            }
        }),
        readOnly: false,
        async run(args) {
            const target = await tableTarget(builder);
            const columns = await columnsOf(cache, target);
            const column = resolveColumn(columns, target.draft.tableName, String(args.column));
            const draft = editedDraft(
                withColumnFilters(target.draft, column, readFilters(args.filters))
            );
            builder.writeDraft(target.block.id, draft);
            return describeWritten(target.block, draft, target.block.coordinateColumns);
        }
    };

    const setTimeRange: ToolEntry = {
        name: "set_time_range",
        description:
            "Set a time range on a timestamp or date column. Use ISO dates, for example 2020-01-01T00:00:00Z. Give start, end or both.",
        parameters: strictObject({
            column: { type: "string", minLength: 1 },
            start: NULLABLE_STRING,
            end: NULLABLE_STRING
        }),
        readOnly: false,
        async run(args) {
            const target = await tableTarget(builder);
            const columns = await columnsOf(cache, target);
            const column = resolveColumn(columns, target.draft.tableName, String(args.column));
            const draft = editedDraft(
                withTimeRange(target.draft, column, readText(args.start), readText(args.end))
            );
            builder.writeDraft(target.block.id, draft);
            return describeWritten(target.block, draft, target.block.coordinateColumns);
        }
    };

    const setArea: ToolEntry = {
        name: "set_area",
        description:
            "Limit the query to a box in degrees. Needs a latitude and a longitude column in the query.",
        parameters: strictObject({
            west: { type: "number" },
            south: { type: "number" },
            east: { type: "number" },
            north: { type: "number" }
        }),
        readOnly: false,
        async run(args) {
            const target = await tableTarget(builder);
            const names = target.draft.selectedFields.map((field) => field.name);
            const pair = resolveCoordinateColumns(target.block.coordinateColumns, names);
            const box = {
                west: Number(args.west),
                south: Number(args.south),
                east: Number(args.east),
                north: Number(args.north)
            };
            const draft = editedDraft(withBox(target.draft, box, pair));
            builder.writeDraft(target.block.id, draft);
            return describeWritten(target.block, draft, target.block.coordinateColumns);
        }
    };

    const reads: ToolEntry[] = [];
    if (permissions.count) {
        reads.push(countRows);
    }
    return [...reads, setTable, setColumns, setColumnFilters, setTimeRange, setArea];
}

/** The tools of one turn: metadata always, query reads on every page, writes only on the workbench. */
export function toolsForPage(
    host: StudioHost,
    builder: BuilderHost,
    cache: MetadataCache,
    permissions: AssistantPermissions
): ToolEntry[] {
    const tools = [...metadataTools(host, cache), ...nodeTools(host)];
    if (permissions.statistics) {
        tools.push(...columnValuesTools(host, cache));
    }
    if (builder.page()) {
        tools.push(
            ...viewTools(builder, cache),
            ...queryReadTools(builder),
            ...sqlReadTools(builder)
        );
    }
    if (builder.page() !== "workbench") {
        return tools;
    }
    return [
        ...tools,
        ...builderTools(host, builder, cache, permissions),
        ...sqlTools(builder, permissions),
        ...previewTools(builder)
    ];
}
