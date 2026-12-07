import { describe, expect, it } from "vitest";
import type { CoordinatePair } from "@/geo/spatial-selection";
import { makeRingSelection } from "@/geo/spatial-selection";
import type { QueryDraft } from "@/query/draft";
import type { BuilderBlock, BuilderHost, HostNode, PageId, StudioHost } from "../../host-api";
import { MetadataCache } from "../../metadata-cache";
import { runToolCall, type ToolContext } from "../../registry";
import type { AssistantPermissions } from "../../types";
import { builderTools, toolsForPage } from "../builder";

const NODE: HostNode = { name: "IHM", url: "https://ihm.test" };

const COLUMNS = [
    { name: "Latitude", type: "Float64" },
    { name: "Longitude", type: "Float64" },
    { name: "TEMP", type: "Float64" },
    { name: "time", type: { Timestamp: ["Millisecond", null] } },
    { name: "platform", type: { Dictionary: ["Int32", "Utf8"] } }
];

const host: StudioHost = {
    node: () => NODE,
    tables: async () => ["ctd", "argo"],
    tableSchema: async () => ({
        fields: COLUMNS.map((column) => ({
            name: column.name,
            data_type: column.type,
            nullable: true,
            metadata: {}
        })),
        metadata: {}
    }),
    datasets: async () => []
};

const PERMISSIONS: AssistantPermissions = {
    descriptions: true,
    statistics: false,
    rows: false,
    sql: false,
    ownLanguage: false
};

function emptyDraft(): QueryDraft {
    return { tableName: "", selectedFields: [], outputFormat: "arrow" };
}

function makeBlock(overrides: Partial<BuilderBlock> = {}): BuilderBlock {
    return {
        id: "b1",
        name: "Query 1",
        mode: "builder",
        draft: emptyDraft(),
        coordinateColumns: null,
        compiled: null,
        node: NODE,
        ...overrides
    };
}

const COMPILED = { from: "ctd", select: [{ column: "TEMP" }] } as never;

interface Write {
    id: string;
    draft: QueryDraft;
    args: unknown[];
}

function makeBuilder(block: BuilderBlock | null, page: PageId | null = "workbench") {
    const writes: Write[] = [];
    let builderBlockCalls = 0;
    const builder: BuilderHost = {
        page: () => page,
        block: () => block,
        builderBlock: async () => {
            builderBlockCalls += 1;
            if (!block) {
                throw new Error("no block");
            }
            return block;
        },
        writeDraft: (id, draft, ...rest) => {
            writes.push({ id, draft, args: rest });
            if (block) {
                block = { ...block, draft };
            }
        },
        querySql: (compiled) => `SQL of ${JSON.stringify(compiled)}`
    };
    return { builder, writes, builderBlockCalls: () => builderBlockCalls };
}

async function run(builder: BuilderHost, name: string, args: unknown = {}) {
    const tools = builderTools(host, builder, new MetadataCache(host));
    const ctx: ToolContext = { permissions: PERMISSIONS, signal: new AbortController().signal };
    const outcome = await runToolCall(
        tools,
        { id: "c", name, arguments: JSON.stringify(args) },
        ctx
    );
    return { ok: outcome.ok, body: JSON.parse(outcome.content) };
}

function field(name: string, type: unknown, filters: object[] = []) {
    return { name, type, selected_filters: filters } as never;
}

function filledDraft(): QueryDraft {
    return {
        tableName: "ctd",
        outputFormat: "arrow",
        selectedFields: [
            field("Latitude", "Float64"),
            field("Longitude", "Float64"),
            field("TEMP", "Float64", [
                {
                    label: "x",
                    filter_value: { type: "range_numeric", min: 1, max: 5 }
                }
            ])
        ],
        spatialFilter: makeRingSelection("box", [
            [-10, 40],
            [10, 40],
            [10, 50],
            [-10, 50]
        ])
    };
}

describe("builder tools", () => {
    it("gives the page error off the workbench", async () => {
        const { builder, writes } = makeBuilder(makeBlock(), "map");
        for (const [name, args] of [
            ["get_query", {}],
            ["set_table", { table_name: "ctd" }],
            ["set_columns", { columns: ["TEMP"] }]
        ] as const) {
            const result = await run(builder, name, args);
            expect(result.ok).toBe(false);
            expect(result.body.error).toBe(
                "Open the Data Explorer (/queries/workbench) to change the query."
            );
        }
        expect(writes).toEqual([]);
    });

    it("reads an empty query", async () => {
        const { builder, builderBlockCalls } = makeBuilder(makeBlock());
        const result = await run(builder, "get_query");
        expect(result.body).toEqual({
            node: "IHM",
            block: "Query 1",
            mode: "builder",
            table: null,
            columns: [],
            area: null,
            coordinate_columns: null,
            complete: false,
            compiled: null
        });
        expect(builderBlockCalls()).toBe(0);
    });

    it("returns the compiled query", async () => {
        const { builder } = makeBuilder(makeBlock({ draft: filledDraft(), compiled: COMPILED }));
        const result = await run(builder, "get_query");
        expect(result.body.compiled).toEqual(COMPILED);
    });

    it("returns null for a query that does not compile", async () => {
        const { builder } = makeBuilder(makeBlock({ draft: filledDraft(), compiled: null }));
        const result = await run(builder, "get_query");
        expect(result.body.compiled).toBeNull();
    });

    it("returns the SQL of the active block", async () => {
        const { builder, writes, builderBlockCalls } = makeBuilder(
            makeBlock({ draft: filledDraft(), compiled: COMPILED })
        );
        const result = await run(builder, "get_query_sql");
        expect(result.ok).toBe(true);
        expect(result.body).toEqual({ sql: `SQL of ${JSON.stringify(COMPILED)}` });
        expect(writes).toEqual([]);
        expect(builderBlockCalls()).toBe(0);
    });

    it("refuses SQL for a SQL block", async () => {
        const { builder } = makeBuilder(makeBlock({ mode: "sql", draft: null }));
        const result = await run(builder, "get_query_sql");
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(
            "get_query_sql reads a builder block. This block is a SQL block."
        );
    });

    it("refuses SQL for an incomplete query", async () => {
        const incomplete = "The query is not complete. Select a table and at least one column.";
        for (const block of [makeBlock({ compiled: null }), null]) {
            const { builder } = makeBuilder(block);
            const result = await run(builder, "get_query_sql");
            expect(result.ok).toBe(false);
            expect(result.body.error).toBe(incomplete);
        }
    });

    it("gives the page error for get_query_sql off the workbench", async () => {
        const { builder } = makeBuilder(makeBlock({ compiled: COMPILED }), "map");
        const result = await run(builder, "get_query_sql");
        expect(result.body.error).toBe(
            "Open the Data Explorer (/queries/workbench) to change the query."
        );
    });

    it("gives a pending query when there is no block", async () => {
        const { builder } = makeBuilder(null);
        const result = await run(builder, "get_query");
        expect(result.body).toEqual({
            node: null,
            block: null,
            mode: "builder",
            table: null,
            pending: true
        });
    });

    it("reads columns, filters and area", async () => {
        const { builder } = makeBuilder(makeBlock({ draft: filledDraft() }));
        const result = await run(builder, "get_query");
        expect(result.body.table).toBe("ctd");
        expect(result.body.columns[2]).toEqual({
            name: "TEMP",
            type: "Float64",
            filters: [{ op: "between", value: null, min: 1, max: 5 }]
        });
        expect(result.body.area).toEqual({ west: -10, south: 40, east: 10, north: 50 });
        expect(result.body.coordinate_columns).toEqual({
            latitude: "Latitude",
            longitude: "Longitude"
        });
        expect(result.body.complete).toBe(true);
    });

    it("reads a SQL block", async () => {
        const { builder } = makeBuilder(makeBlock({ mode: "sql", draft: null }));
        const result = await run(builder, "get_query");
        expect(result.body).toEqual({ node: "IHM", block: "Query 1", mode: "sql" });
    });

    it("reads a block with no draft", async () => {
        const { builder } = makeBuilder(makeBlock({ draft: null }));
        const result = await run(builder, "get_query");
        expect(result.body).toEqual({
            node: "IHM",
            block: "Query 1",
            mode: "builder",
            table: null,
            pending: true
        });
    });

    it("sets a table and drops the pair", async () => {
        const pair: CoordinatePair = { latitude: "a", longitude: "b" };
        const { builder, writes } = makeBuilder(
            makeBlock({ draft: filledDraft(), coordinateColumns: pair })
        );
        const result = await run(builder, "set_table", { table_name: "argo" });
        expect(result.ok).toBe(true);
        expect(writes.length).toBe(1);
        expect(writes[0].draft.tableName).toBe("argo");
        expect(writes[0].draft.selectedFields).toEqual([]);
        expect(writes[0].args).toEqual([null]);
        expect(result.body.table).toBe("argo");
        expect(result.body.coordinate_columns).toBeNull();
    });

    it("sets a table on a block with no draft", async () => {
        const { builder, writes } = makeBuilder(makeBlock({ draft: null }));
        const result = await run(builder, "set_table", { table_name: "CTD" });
        expect(result.ok).toBe(true);
        expect(writes[0].draft.tableName).toBe("ctd");
    });

    it("refuses an unknown table", async () => {
        const { builder, writes } = makeBuilder(makeBlock());
        const result = await run(builder, "set_table", { table_name: "nope" });
        expect(result.ok).toBe(false);
        expect(result.body.error).toContain('Unknown table "nope"');
        expect(writes).toEqual([]);
    });

    it("resolves a column name case-insensitively", async () => {
        const { builder, writes } = makeBuilder(
            makeBlock({ draft: { ...emptyDraft(), tableName: "ctd" } })
        );
        const result = await run(builder, "set_columns", { columns: ["temp", "LATITUDE"] });
        expect(result.ok).toBe(true);
        expect(writes[0].draft.selectedFields.map((item) => item.name)).toEqual([
            "TEMP",
            "Latitude"
        ]);
    });

    it("refuses an unknown column", async () => {
        const { builder, writes } = makeBuilder(
            makeBlock({ draft: { ...emptyDraft(), tableName: "ctd" } })
        );
        const result = await run(builder, "set_columns", { columns: ["TEMP", "salinity"] });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(
            'Unknown column "salinity" in table "ctd". Call describe_table to see the columns.'
        );
        expect(writes).toEqual([]);
    });

    it("needs a table before columns", async () => {
        const { builder, writes } = makeBuilder(makeBlock());
        const result = await run(builder, "set_columns", { columns: ["TEMP"] });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("No table is selected. Call set_table first.");
        expect(writes).toEqual([]);
    });

    it("returns the new query after a write", async () => {
        const { builder } = makeBuilder(
            makeBlock({ draft: { ...emptyDraft(), tableName: "ctd" } })
        );
        const result = await run(builder, "set_column_filters", {
            column: "TEMP",
            filters: [{ op: "gt", value: 4 }]
        });
        expect(result.ok).toBe(true);
        expect(result.body.columns).toEqual([
            {
                name: "TEMP",
                type: "Float64",
                filters: [{ op: "gt", value: 4, min: null, max: null }]
            }
        ]);
        expect(result.body.complete).toBe(true);
    });

    it("sets a time range", async () => {
        const { builder } = makeBuilder(
            makeBlock({ draft: { ...emptyDraft(), tableName: "ctd" } })
        );
        const result = await run(builder, "set_time_range", {
            column: "time",
            start: "2020-01-01T00:00:00Z",
            end: null
        });
        expect(result.ok).toBe(true);
        expect(result.body.columns[0].filters[0]).toMatchObject({
            op: "gte",
            value: "2020-01-01T00:00:00Z"
        });
    });

    it("passes the edit error through", async () => {
        const { builder, writes } = makeBuilder(
            makeBlock({ draft: { ...emptyDraft(), tableName: "ctd" } })
        );
        const result = await run(builder, "set_column_filters", {
            column: "platform",
            filters: [{ op: "gt", value: "a" }]
        });
        expect(result.ok).toBe(false);
        expect(result.body.error).toContain("dictionary column");
        expect(writes).toEqual([]);
    });

    it("keeps the pair on set_area", async () => {
        const pair: CoordinatePair = { latitude: "Latitude", longitude: "Longitude" };
        const { builder, writes } = makeBuilder(
            makeBlock({ draft: { ...filledDraft(), spatialFilter: null }, coordinateColumns: pair })
        );
        const result = await run(builder, "set_area", { west: -5, south: 0, east: 5, north: 10 });
        expect(result.ok).toBe(true);
        expect(writes[0].args).toEqual([]);
        expect(result.body.area).toEqual({ west: -5, south: 0, east: 5, north: 10 });
        expect(result.body.coordinate_columns).toEqual(pair);
    });

    it("refuses an area with no coordinate columns", async () => {
        const { builder, writes } = makeBuilder(
            makeBlock({
                draft: {
                    ...emptyDraft(),
                    tableName: "ctd",
                    selectedFields: [field("TEMP", "Float64")]
                }
            })
        );
        const result = await run(builder, "set_area", { west: -5, south: 0, east: 5, north: 10 });
        expect(result.ok).toBe(false);
        expect(writes).toEqual([]);
    });

    it("refuses a SQL block on a write", async () => {
        const { builder } = makeBuilder(makeBlock({ mode: "sql", draft: null }));
        const result = await run(builder, "set_table", { table_name: "ctd" });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(
            "The active block is a SQL block. Switch it to the builder first."
        );
    });

    it("reads an antimeridian box back", async () => {
        const pair: CoordinatePair = { latitude: "Latitude", longitude: "Longitude" };
        const { builder } = makeBuilder(
            makeBlock({ draft: { ...filledDraft(), spatialFilter: null }, coordinateColumns: pair })
        );
        const result = await run(builder, "set_area", {
            west: 170,
            south: 0,
            east: -170,
            north: 10
        });
        expect(result.ok).toBe(true);
        expect(result.body.area).toEqual({ west: 170, south: 0, east: -170, north: 10 });
    });

    it("needs at least one column", async () => {
        const { builder, writes } = makeBuilder(makeBlock({ draft: filledDraft() }));
        const result = await run(builder, "set_columns", { columns: [] });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("Give at least one column.");
        expect(writes).toEqual([]);
    });

    it("marks only the get tools as read-only", () => {
        const { builder } = makeBuilder(makeBlock());
        const tools = builderTools(host, builder, new MetadataCache(host));
        expect(tools.filter((tool) => tool.readOnly).map((tool) => tool.name)).toEqual([
            "get_query",
            "get_query_sql"
        ]);
    });

    it("offers builder tools only on the workbench", () => {
        const cache = new MetadataCache(host);
        const onBench = toolsForPage(host, makeBuilder(makeBlock(), "workbench").builder, cache);
        const onMap = toolsForPage(host, makeBuilder(makeBlock(), "map").builder, cache);
        expect(onBench.map((tool) => tool.name)).toEqual([
            "list_tables",
            "describe_table",
            "search_columns",
            "list_datasets",
            "get_query",
            "get_query_sql",
            "set_table",
            "set_columns",
            "set_column_filters",
            "set_time_range",
            "set_area"
        ]);
        expect(onMap.map((tool) => tool.name)).toEqual([
            "list_tables",
            "describe_table",
            "search_columns",
            "list_datasets"
        ]);
    });

    it("tells the model that filters on one column are AND-joined", () => {
        const cache = new MetadataCache(host);
        const tools = builderTools(host, makeBuilder(makeBlock(), "workbench").builder, cache);
        const tool = tools.find((entry) => entry.name === "set_column_filters");
        expect(tool?.description).toContain("Several filters on one column are AND-joined.");
        expect(tool?.description).toContain("Use one filter per column. Use between for a range.");
    });
});
