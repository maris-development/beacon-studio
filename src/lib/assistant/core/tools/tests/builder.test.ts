import { describe, expect, it } from "vitest";
import type { CoordinatePair } from "@/geo/spatial-selection";
import { makeRingSelection } from "@/geo/spatial-selection";
import type { QueryDraft } from "@/query/draft";
import type { BuilderBlock, BuilderHost, HostNode, PageId, StudioHost } from "../../host-api";
import { MetadataCache } from "../../metadata-cache";
import { runToolCall, ToolError, type ToolContext } from "../../registry";
import type { AssistantPermissions } from "../../types";
import { builderTools, queryReadTools, toolsForPage } from "../builder";
import { SQL_BLOCK_ERROR } from "../common";

const NODE: HostNode = { name: "IHM", url: "https://ihm.test" };
const DEV: HostNode = { name: "DEV", url: "https://dev.test" };

const COLUMNS = [
    { name: "Latitude", type: "Float64" },
    { name: "Longitude", type: "Float64" },
    { name: "TEMP", type: "Float64" },
    { name: "time", type: { Timestamp: ["Millisecond", null] } },
    { name: "platform", type: { Dictionary: ["Int32", "Utf8"] } }
];

const host: StudioHost = {
    node: () => NODE,
    nodes: () => [NODE, DEV],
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
    datasets: async () => [],
    functions: async () => [],
    runSql: async () => ({ columns: [], kinds: [], rows: [], truncated: false })
};

const PERMISSIONS: AssistantPermissions = {
    descriptions: true,
    statistics: false,
    rows: false,
    sql: false,
    ownLanguage: false,
    count: false
};

const COUNT_ON: AssistantPermissions = { ...PERMISSIONS, count: true };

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
        sql: "",
        ...overrides
    };
}

const COMPILED = { from: "ctd", select: [{ column: "TEMP" }] } as never;

interface Write {
    id: string;
    draft: QueryDraft;
    args: unknown[];
}

type CountRows = BuilderHost["countRows"];

const COUNT_42: CountRows = async () => ({ count: 42, seconds: 0.3 });

function makeBuilder(
    block: BuilderBlock | null,
    page: PageId | null = "workbench",
    countRows: CountRows = COUNT_42
) {
    const writes: Write[] = [];
    const counts: string[] = [];
    const tableBlocks: (HostNode | null)[] = [];
    const picks: [string, string][] = [];
    let builderBlockCalls = 0;
    let added = 0;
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
        // The rule of Studio: a SQL block or another node gets a new block.
        tableBlock: async (node) => {
            tableBlocks.push(node);
            const other = node !== null && block?.node?.url !== node.url;
            if (!block || block.mode === "sql" || other) {
                added += 1;
                block = makeBlock({ id: `new${added}`, node: node ?? block?.node ?? NODE });
            }
            return block;
        },
        pickTable: (id, table) => {
            picks.push([id, table]);
            if (!block) {
                throw new Error("no block");
            }
            block = {
                ...block,
                draft: { ...emptyDraft(), tableName: table },
                coordinateColumns: null,
                compiled: null
            };
            return block;
        },
        writeDraft: (id, draft, ...rest) => {
            writes.push({ id, draft, args: rest });
            if (block) {
                block = { ...block, draft };
            }
        },
        querySql: (compiled) => `SQL of ${JSON.stringify(compiled)}`,
        countRows: (id, signal) => {
            counts.push(id);
            return countRows(id, signal);
        },
        writeSql: (_id, sql) => makeBlock({ sql }),
        addSqlBlock: (sql) => makeBlock({ sql }),
        requireFilter: () => false,
        runReason: () => null,
        preview: async () => ({ columns: [], kinds: [], rows: [], truncated: false }),
        openView: async () => {},
        setChart: () => {},
        setMapCamera: () => {}
    };
    return {
        builder,
        writes,
        counts,
        tableBlocks,
        picks,
        builderBlockCalls: () => builderBlockCalls,
        added: () => added
    };
}

async function run(builder: BuilderHost, name: string, args: unknown = {}) {
    const tools = [
        ...queryReadTools(builder),
        ...builderTools(host, builder, new MetadataCache(host), COUNT_ON)
    ];
    const ctx: ToolContext = {
        permissions: COUNT_ON,
        signal: new AbortController().signal,
        approve: async () => false
    };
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
    it("reads the query off the workbench", async () => {
        const { builder } = makeBuilder(makeBlock(), "map");
        const result = await run(builder, "get_query");
        expect(result.ok).toBe(true);
        expect(result.body.mode).toBe("builder");
    });

    it("gives the page error with no page", async () => {
        const { builder } = makeBuilder(makeBlock(), null);
        for (const name of ["get_query", "get_query_sql"]) {
            const result = await run(builder, name);
            expect(result.ok).toBe(false);
            expect(result.body.error).toBe("Open a Studio page first.");
        }
    });

    it("offers the read tools on the chart page and no write tool", () => {
        const cache = new MetadataCache(host);
        const names = toolsForPage(host, makeBuilder(makeBlock(), "chart").builder, cache, {
            ...COUNT_ON,
            sql: true
        }).map((tool) => tool.name);
        for (const name of ["get_query", "get_query_sql", "get_sql", "show_view"]) {
            expect(names).toContain(name);
        }
        for (const name of ["set_table", "set_columns", "count_rows", "set_sql", "preview_query"]) {
            expect(names).not.toContain(name);
        }
    });

    it("reads the query of the block on the chart page", async () => {
        const { builder } = makeBuilder(
            makeBlock({ draft: filledDraft(), compiled: COMPILED }),
            "chart"
        );
        const result = await run(builder, "get_query");
        expect(result.ok).toBe(true);
        expect(result.body.table).toBe("ctd");
        expect(result.body.mode).toBe("builder");
    });

    it("gives the page error for a write off the workbench", async () => {
        const { builder, writes, picks, tableBlocks } = makeBuilder(makeBlock(), "map");
        for (const [name, args] of [
            ["set_table", { table_name: "ctd", node: null }],
            ["set_columns", { columns: ["TEMP"] }]
        ] as const) {
            const result = await run(builder, name, args);
            expect(result.ok).toBe(false);
            expect(result.body.error).toBe(
                "Open the Data Explorer (/queries/workbench) to change the query."
            );
        }
        expect(writes).toEqual([]);
        expect(picks).toEqual([]);
        expect(tableBlocks).toEqual([]);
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

    it("returns the SQL of the block on the map page", async () => {
        const { builder } = makeBuilder(makeBlock({ compiled: COMPILED }), "map");
        const result = await run(builder, "get_query_sql");
        expect(result.ok).toBe(true);
        expect(result.body).toEqual({ sql: `SQL of ${JSON.stringify(COMPILED)}` });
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
        const { builder, picks } = makeBuilder(
            makeBlock({ draft: filledDraft(), coordinateColumns: pair })
        );
        const result = await run(builder, "set_table", { table_name: "argo", node: null });
        expect(result.ok).toBe(true);
        expect(picks).toEqual([["b1", "argo"]]);
        expect(result.body.table).toBe("argo");
        expect(result.body.columns).toEqual([]);
        expect(result.body.coordinate_columns).toBeNull();
    });

    it("picks the table through pickTable", async () => {
        const { builder, writes, picks, tableBlocks } = makeBuilder(makeBlock());
        const result = await run(builder, "set_table", { table_name: "ctd", node: null });
        expect(result.ok).toBe(true);
        expect(tableBlocks).toEqual([null]);
        expect(picks).toEqual([["b1", "ctd"]]);
        expect(writes).toEqual([]);
    });

    it("starts a block on another node", async () => {
        const { builder, tableBlocks, picks, added } = makeBuilder(makeBlock());
        const result = await run(builder, "set_table", { table_name: "ctd", node: "DEV" });
        expect(result.ok).toBe(true);
        expect(tableBlocks).toEqual([{ name: "DEV", url: "https://dev.test" }]);
        expect(added()).toBe(1);
        expect(picks).toEqual([["new1", "ctd"]]);
        expect(result.body.node).toBe("DEV");
    });

    it("keeps the block for its own node", async () => {
        const { builder, tableBlocks, picks, added } = makeBuilder(
            makeBlock({ draft: filledDraft() })
        );
        const result = await run(builder, "set_table", { table_name: "argo", node: "IHM" });
        expect(result.ok).toBe(true);
        expect(tableBlocks).toEqual([NODE]);
        expect(added()).toBe(0);
        expect(picks).toEqual([["b1", "argo"]]);
    });

    it("starts a builder block next to a SQL block", async () => {
        const { builder, picks, added } = makeBuilder(makeBlock({ mode: "sql", draft: null }));
        const result = await run(builder, "set_table", { table_name: "ctd", node: null });
        expect(result.ok).toBe(true);
        expect(added()).toBe(1);
        expect(picks).toEqual([["new1", "ctd"]]);
        expect(result.body.mode).toBe("builder");
    });

    it("refuses an unknown node before it starts a block", async () => {
        const { builder, tableBlocks, picks } = makeBuilder(makeBlock());
        const result = await run(builder, "set_table", { table_name: "ctd", node: "nope" });
        expect(result.ok).toBe(false);
        expect(result.body.error).toContain('Unknown node "nope"');
        expect(tableBlocks).toEqual([]);
        expect(picks).toEqual([]);
    });

    it("tells the model that Studio starts a new block", () => {
        const tools = builderTools(
            host,
            makeBuilder(makeBlock()).builder,
            new MetadataCache(host),
            PERMISSIONS
        );
        const tool = tools.find((entry) => entry.name === "set_table");
        expect(tool?.description).toContain(
            "A SQL block or another node keeps its block: Studio starts a new block."
        );
    });

    it("sets a table on a block with no draft", async () => {
        const { builder, picks } = makeBuilder(makeBlock({ draft: null }));
        const result = await run(builder, "set_table", { table_name: "CTD", node: null });
        expect(result.ok).toBe(true);
        expect(picks).toEqual([["b1", "ctd"]]);
    });

    it("refuses an unknown table", async () => {
        const { builder, writes, picks } = makeBuilder(makeBlock());
        const result = await run(builder, "set_table", { table_name: "nope", node: null });
        expect(result.ok).toBe(false);
        expect(result.body.error).toContain('Unknown table "nope"');
        expect(writes).toEqual([]);
        expect(picks).toEqual([]);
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

    it("refuses set_columns on a SQL block and adds no block", async () => {
        const { builder, writes, added } = makeBuilder(makeBlock({ mode: "sql", draft: null }));
        const result = await run(builder, "set_columns", { columns: ["TEMP"] });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(SQL_BLOCK_ERROR);
        expect(SQL_BLOCK_ERROR).toBe(
            "The active block is a SQL block. Use set_sql to change its SQL, or call set_table to start a builder query."
        );
        expect(added()).toBe(0);
        expect(writes).toEqual([]);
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

    it("marks only the read tools as read-only", () => {
        const { builder } = makeBuilder(makeBlock());
        const tools = builderTools(host, builder, new MetadataCache(host), COUNT_ON);
        expect(tools.filter((tool) => tool.readOnly).map((tool) => tool.name)).toEqual([
            "count_rows"
        ]);
        expect(queryReadTools(builder).map((tool) => tool.name)).toEqual([
            "get_query",
            "get_query_sql"
        ]);
        expect(queryReadTools(builder).every((tool) => tool.readOnly)).toBe(true);
    });

    it("offers count_rows only with the permission", () => {
        const cache = new MetadataCache(host);
        const names = (page: PageId, permissions: AssistantPermissions) =>
            toolsForPage(host, makeBuilder(makeBlock(), page).builder, cache, permissions).map(
                (tool) => tool.name
            );
        expect(names("workbench", PERMISSIONS)).not.toContain("count_rows");
        expect(names("map", COUNT_ON)).not.toContain("count_rows");
        const withCount = names("workbench", COUNT_ON);
        expect(withCount.indexOf("count_rows")).toBe(withCount.indexOf("get_sql") + 1);
        const tool = toolsForPage(host, makeBuilder(makeBlock()).builder, cache, COUNT_ON).find(
            (entry) => entry.name === "count_rows"
        );
        expect(tool?.description).toBe(
            "Count the rows of the active builder query with its filters and area. Returns count and seconds. Use it to check a filter before the user clicks Run."
        );
        expect(tool?.readOnly).toBe(true);
    });

    it("counts the rows of the active block", async () => {
        const { builder, writes, counts, builderBlockCalls } = makeBuilder(
            makeBlock({ draft: filledDraft(), compiled: COMPILED })
        );
        const result = await run(builder, "count_rows");
        expect(result.ok).toBe(true);
        expect(result.body).toEqual({ count: 42, seconds: 0.3 });
        expect(counts).toEqual(["b1"]);
        expect(writes).toEqual([]);
        expect(builderBlockCalls()).toBe(0);
    });

    it("refuses a count for a SQL block", async () => {
        const { builder, counts } = makeBuilder(makeBlock({ mode: "sql", draft: null }));
        const result = await run(builder, "count_rows");
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(
            "count_rows counts a builder block. This block is a SQL block."
        );
        expect(counts).toEqual([]);
    });

    it("refuses a count for an incomplete query", async () => {
        for (const block of [makeBlock({ compiled: null }), null]) {
            const { builder, counts } = makeBuilder(block);
            const result = await run(builder, "count_rows");
            expect(result.ok).toBe(false);
            expect(result.body.error).toBe(
                "The query is not complete. Select a table and at least one column."
            );
            expect(counts).toEqual([]);
        }
    });

    it("refuses a count when the permission goes off", async () => {
        const { builder, counts } = makeBuilder(makeBlock({ compiled: COMPILED }));
        // The toolkit holds count_rows, but the run reads the permissions of now.
        const tools = builderTools(host, builder, new MetadataCache(host), COUNT_ON);
        const outcome = await runToolCall(
            tools,
            { id: "c", name: "count_rows", arguments: "{}" },
            {
                permissions: PERMISSIONS,
                signal: new AbortController().signal,
                approve: async () => false
            }
        );
        expect(outcome.ok).toBe(false);
        expect(JSON.parse(outcome.content).error).toBe(
            "Counting rows is off in the assistant settings."
        );
        expect(counts).toEqual([]);
    });

    it("passes the server message through", async () => {
        const failing: CountRows = async () => {
            throw new ToolError("Table ctd does not exist.");
        };
        const { builder } = makeBuilder(makeBlock({ compiled: COMPILED }), "workbench", failing);
        const result = await run(builder, "count_rows");
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("Table ctd does not exist.");
    });

    it("gives the page error for count_rows off the workbench", async () => {
        const { builder, counts } = makeBuilder(makeBlock({ compiled: COMPILED }), "map");
        const result = await run(builder, "count_rows");
        expect(result.body.error).toBe(
            "Open the Data Explorer (/queries/workbench) to change the query."
        );
        expect(counts).toEqual([]);
    });

    it("offers builder tools only on the workbench", () => {
        const cache = new MetadataCache(host);
        const onBench = toolsForPage(
            host,
            makeBuilder(makeBlock(), "workbench").builder,
            cache,
            PERMISSIONS
        );
        const onMap = toolsForPage(
            host,
            makeBuilder(makeBlock(), "map").builder,
            cache,
            PERMISSIONS
        );
        expect(onBench.map((tool) => tool.name)).toEqual([
            "list_tables",
            "describe_table",
            "search_columns",
            "list_datasets",
            "list_functions",
            "list_nodes",
            "show_view",
            "get_query",
            "get_query_sql",
            "get_sql",
            "set_table",
            "set_columns",
            "set_column_filters",
            "set_time_range",
            "set_area",
            "preview_query"
        ]);
        expect(onMap.map((tool) => tool.name)).toEqual([
            "list_tables",
            "describe_table",
            "search_columns",
            "list_datasets",
            "list_functions",
            "list_nodes",
            "show_view",
            "set_map_view",
            "get_query",
            "get_query_sql",
            "get_sql"
        ]);
    });

    it("offers set_sql only with the permission", () => {
        const cache = new MetadataCache(host);
        const names = (permissions: AssistantPermissions) =>
            toolsForPage(host, makeBuilder(makeBlock()).builder, cache, permissions).map(
                (tool) => tool.name
            );
        expect(names({ ...PERMISSIONS, sql: true })).toContain("set_sql");
        expect(names({ ...PERMISSIONS, sql: false })).not.toContain("set_sql");
    });

    it("offers get_sql on every page with a page only", () => {
        const cache = new MetadataCache(host);
        const names = (page: PageId | null) =>
            toolsForPage(host, makeBuilder(makeBlock(), page).builder, cache, PERMISSIONS).map(
                (tool) => tool.name
            );
        expect(names("workbench")).toContain("get_sql");
        expect(names("map")).toContain("get_sql");
        expect(names(null)).not.toContain("get_sql");
    });

    it("tells the model that filters on one column are AND-joined", () => {
        const cache = new MetadataCache(host);
        const tools = builderTools(
            host,
            makeBuilder(makeBlock(), "workbench").builder,
            cache,
            PERMISSIONS
        );
        const tool = tools.find((entry) => entry.name === "set_column_filters");
        expect(tool?.description).toContain("Several filters on one column are AND-joined.");
        expect(tool?.description).toContain("Use one filter per column. Use between for a range.");
    });
});
