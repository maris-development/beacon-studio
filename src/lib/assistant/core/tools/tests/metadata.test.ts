import { describe, expect, it } from "vitest";
import { readOnlyReason } from "@/sql/guard";
import type { BuilderHost, DatasetRow, HostNode, PreviewRows, StudioHost } from "../../host-api";
import { MetadataCache } from "../../metadata-cache";
import { DENIED_ERROR, runToolCall, type ApprovalRequest, type ToolContext } from "../../registry";
import { CELL_LIMIT } from "../../summarise";
import type { AssistantPermissions } from "../../types";
import { toolsForPage } from "../builder";
import { columnValuesTools, metadataTools } from "../metadata";

const NODE: HostNode = { name: "IHM", url: "https://ihm.test" };
const DEV: HostNode = { name: "DEV", url: "https://dev.test" };

interface FakeOptions {
    sql?: (sql: string) => PreviewRows;
    node?: HostNode | null;
    tables?: string[];
    comments?: Record<string, string>;
    columns?: Record<string, { name: string; comment?: string; type?: unknown }[]>;
    failing?: string[];
    functions?: unknown;
}

function makeHost(options: FakeOptions) {
    const datasetCalls: { pattern: string | null; limit: number }[] = [];
    const schemaCalls: string[] = [];
    const schemaNodes: string[] = [];
    const sqlCalls: string[] = [];
    const sqlNodes: string[] = [];
    const host: StudioHost = {
        node: () => {
            if (options.node === undefined) {
                return NODE;
            }
            return options.node;
        },
        nodes: () => [NODE, DEV],
        tables: async () => options.tables ?? [],
        tableSchema: async (node, table) => {
            schemaCalls.push(table);
            schemaNodes.push(node.name);
            if (options.failing?.includes(table)) {
                throw new Error("no schema");
            }
            const columns = options.columns?.[table] ?? [];
            const tableMeta: Record<string, string> = {};
            const comment = options.comments?.[table];
            if (comment) {
                tableMeta.comment = comment;
            }
            return {
                fields: columns.map((column) => {
                    const metadata: Record<string, string> = {};
                    if (column.comment) {
                        metadata.comment = column.comment;
                    }
                    return {
                        name: column.name,
                        data_type: column.type ?? "Float64",
                        nullable: true,
                        metadata
                    };
                }),
                metadata: tableMeta
            };
        },
        datasets: async (_node, query) => {
            datasetCalls.push(query);
            const rows: DatasetRow[] = [{ path: "a/b.nc", format: "netcdf", size: 10 }];
            return rows;
        },
        functions: async () => options.functions ?? [],
        runSql: async (node, sql) => {
            sqlCalls.push(sql);
            sqlNodes.push(node.name);
            if (!options.sql) {
                throw new Error("no sql");
            }
            return options.sql(sql);
        }
    };
    return { host, datasetCalls, schemaCalls, schemaNodes, sqlCalls, sqlNodes };
}

const ALL_ON: AssistantPermissions = {
    descriptions: true,
    statistics: false,
    rows: false,
    sql: false,
    ownLanguage: false,
    count: false
};

async function run(host: StudioHost, name: string, args: unknown, permissions = ALL_ON) {
    const tools = metadataTools(host, new MetadataCache(host));
    const ctx: ToolContext = {
        permissions,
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

const many = Array.from({ length: 120 }, (_, index) => `table_${String(index).padStart(3, "0")}`);

const DATE_PART = {
    name: "date_part",
    description: "Returns a part of a date",
    params: [
        { name: "part", data_type: "Utf8" },
        { name: "date", data_type: "Date32" }
    ],
    return_type: "Float64"
};

describe("metadata tools", () => {
    it("lists the functions of the node", async () => {
        const { host } = makeHost({ functions: [DATE_PART, { name: "abs" }].reverse() });
        const result = await run(host, "list_functions", {});
        expect(result.body).toEqual({
            node: "IHM",
            total: 2,
            offset: 0,
            next_offset: null,
            functions: [
                { signature: "abs()" },
                {
                    signature: "date_part(part: Utf8, date: Date32) → Float64",
                    description: "Returns a part of a date"
                }
            ]
        });
        expect("description" in result.body.functions[0]).toBe(false);
    });

    it("finds a function by search", async () => {
        const { host } = makeHost({ functions: [DATE_PART, { name: "abs" }] });
        const result = await run(host, "list_functions", { search: "date" });
        expect(result.body.total).toBe(1);
        expect(result.body.functions[0].signature).toContain("date_part");
    });

    it("pages the function list", async () => {
        const functions = Array.from({ length: 60 }, (_, index) => ({
            name: `fn_${String(index).padStart(2, "0")}`
        }));
        const { host } = makeHost({ functions });
        const first = await run(host, "list_functions", {});
        expect(first.body.functions.length).toBe(50);
        expect(first.body.next_offset).toBe(50);
        const last = await run(host, "list_functions", { search: null, offset: 50 });
        expect(last.body.functions.length).toBe(10);
        expect(last.body.next_offset).toBeNull();
    });

    it("pages list_tables by 50 with next_offset", async () => {
        const { host, schemaCalls } = makeHost({ tables: many });
        const first = await run(host, "list_tables", {});
        expect(first.body).toMatchObject({ node: "IHM", total: 120, offset: 0, next_offset: 50 });
        expect(first.body.tables.length).toBe(50);
        expect(schemaCalls.length).toBe(50);
        const last = await run(host, "list_tables", { search: null, offset: 100 });
        expect(last.body.tables.length).toBe(20);
        expect(last.body.next_offset).toBeNull();
        expect(last.body.tables[0].name).toBe("table_100");
    });

    it("filters tables on every search word", async () => {
        const { host } = makeHost({ tables: ["wod_ctd", "wod_xbt", "argo_ctd"] });
        const result = await run(host, "list_tables", { search: "CTD wod", offset: null });
        expect(result.body.total).toBe(1);
        expect(result.body.tables).toEqual([{ name: "wod_ctd" }]);
    });

    it("matches a search word at the start of a name part only", async () => {
        const { host } = makeHost({ tables: ["time_series", "compartiment", "ctd_timestamp"] });
        const result = await run(host, "list_tables", { search: "time" });
        expect(result.body.tables.map((table: { name: string }) => table.name)).toEqual([
            "time_series",
            "ctd_timestamp"
        ]);
    });

    it("searches table descriptions", async () => {
        const { host } = makeHost({
            tables: ["prj_a", "prj_b", "prj_c"],
            comments: { prj_a: "Sea water temperature (CTD)", prj_c: "Benthos counts" },
            failing: ["prj_b"]
        });
        const result = await run(host, "list_tables", { search: "temperature" });
        expect(result.body.total).toBe(1);
        expect(result.body.tables).toEqual([
            { name: "prj_a", description: "Sea water temperature (CTD)" }
        ]);
    });

    it("searches only table names with the permission off", async () => {
        const { host, schemaCalls } = makeHost({
            tables: ["prj_a"],
            comments: { prj_a: "Sea water temperature" }
        });
        const off = { ...ALL_ON, descriptions: false };
        const result = await run(host, "list_tables", { search: "temperature" }, off);
        expect(result.body.total).toBe(0);
        expect(schemaCalls.length).toBe(0);
    });

    it("lists a table without description when its schema fails", async () => {
        const { host } = makeHost({
            tables: ["a", "b"],
            comments: { a: "Table A" },
            failing: ["b"]
        });
        const result = await run(host, "list_tables", {});
        expect(result.ok).toBe(true);
        expect(result.body.tables).toEqual([{ name: "a", description: "Table A" }, { name: "b" }]);
    });

    it("leaves out descriptions with the permission off", async () => {
        const { host, schemaCalls } = makeHost({
            tables: ["a"],
            comments: { a: "Table A" },
            columns: { a: [{ name: "x", comment: "X" }] }
        });
        const off = { ...ALL_ON, descriptions: false };
        const list = await run(host, "list_tables", {}, off);
        expect(list.body.tables).toEqual([{ name: "a" }]);
        expect(schemaCalls.length).toBe(0);
        const described = await run(host, "describe_table", { table_name: "a" }, off);
        expect(JSON.stringify(described.body)).not.toContain("description");
    });

    it("cuts a description to 200 characters", async () => {
        const { host } = makeHost({ tables: ["a"], comments: { a: "y".repeat(300) } });
        const result = await run(host, "list_tables", {});
        const description: string = result.body.tables[0].description;
        expect(description.length).toBe(200);
        expect(description.endsWith("y…")).toBe(true);
    });

    it("describe_table reads the node that the model names", async () => {
        const { host, schemaNodes } = makeHost({ tables: ["a"], columns: { a: [{ name: "x" }] } });

        const result = await run(host, "describe_table", { node: "DEV", table_name: "a" });

        expect(result.ok).toBe(true);
        expect(result.body.node).toBe("DEV");
        expect(schemaNodes).toEqual(["DEV"]);
    });

    it("pages describe_table by 60", async () => {
        const columns = Array.from({ length: 70 }, (_, index) => ({ name: `c${index}` }));
        const { host } = makeHost({
            tables: ["a"],
            columns: { a: columns },
            comments: { a: "Table A" }
        });
        const first = await run(host, "describe_table", { table_name: "a" });
        expect(first.body).toMatchObject({
            table: "a",
            description: "Table A",
            total_columns: 70,
            offset: 0,
            next_offset: 60
        });
        expect(first.body.columns[0]).toEqual({ name: "c0", type: "Float64", nullable: true });
        const second = await run(host, "describe_table", { table_name: "a", offset: 60 });
        expect(second.body.columns.length).toBe(10);
        expect(second.body.next_offset).toBeNull();
    });

    it("searches columns in the description", async () => {
        const { host } = makeHost({
            tables: ["a"],
            columns: { a: [{ name: "TEMP", comment: "Sea water temperature" }, { name: "PSAL" }] }
        });
        const result = await run(host, "describe_table", { table_name: "a", search: "water temp" });
        expect(result.body.total_columns).toBe(1);
        expect(result.body.columns).toEqual([
            { name: "TEMP", type: "Float64", nullable: true, description: "Sea water temperature" }
        ]);
    });

    it("resolves a table name case-insensitively", async () => {
        const { host } = makeHost({ tables: ["WOD_ctd"], columns: { WOD_ctd: [{ name: "x" }] } });
        const result = await run(host, "describe_table", { table_name: "wod_CTD" });
        expect(result.body.table).toBe("WOD_ctd");
    });

    it("gives an unknown table error", async () => {
        const { host } = makeHost({ tables: ["Ab", "aB"] });
        const result = await run(host, "describe_table", { table_name: "nope" });
        expect(result).toEqual({
            ok: false,
            body: { error: 'Unknown table "nope". Call list_tables to find table names.' }
        });
        const ambiguous = await run(host, "describe_table", { table_name: "ab" });
        expect(ambiguous.ok).toBe(false);
    });

    it("finds columns across tables by name and description", async () => {
        const { host } = makeHost({
            tables: ["a", "b", "c"],
            columns: {
                a: [{ name: "temp", comment: "Sea temperature" }, { name: "compartiment" }],
                b: [{ name: "x", comment: "Time of the sample" }]
            },
            failing: ["c"]
        });
        const byName = await run(host, "search_columns", { search: "temp" });
        expect(byName.body.tables).toEqual([
            {
                table: "a",
                columns: [
                    {
                        name: "temp",
                        type: "Float64",
                        nullable: true,
                        description: "Sea temperature"
                    }
                ]
            }
        ]);
        const byDescription = await run(host, "search_columns", { search: "time", types: null });
        expect(byDescription.body).toEqual({
            node: "IHM",
            total_matches: 1,
            total_tables: 1,
            offset: 0,
            next_offset: null,
            unreadable_tables: ["c"],
            tables: [
                {
                    table: "b",
                    columns: [
                        {
                            name: "x",
                            type: "Float64",
                            nullable: true,
                            description: "Time of the sample"
                        }
                    ]
                }
            ]
        });
    });

    it("filters search_columns on the start of the type", async () => {
        const { host } = makeHost({
            tables: ["a"],
            columns: {
                a: [
                    { name: "begindatum", type: { Timestamp: ["Nanosecond", null] } },
                    { name: "datum", type: "Date32" },
                    { name: "waarde" }
                ]
            }
        });
        const result = await run(host, "search_columns", { types: ["timestamp", "Date"] });
        expect(result.body.tables[0].columns).toEqual([
            { name: "begindatum", type: "Timestamp(Nanosecond)", nullable: true },
            { name: "datum", type: "Date32", nullable: true }
        ]);
        const both = await run(host, "search_columns", { search: "datum", types: ["Date"] });
        expect(both.body.total_matches).toBe(1);
    });

    it("needs a search or a type", async () => {
        const { host } = makeHost({ tables: ["a"] });
        for (const args of [{}, { search: " ", types: [] }]) {
            const result = await run(host, "search_columns", args);
            expect(result).toEqual({ ok: false, body: { error: "Give search, types or both." } });
        }
    });

    it("pages search_columns by 50", async () => {
        const columns = Array.from({ length: 30 }, (_, index) => ({ name: `c${index}` }));
        const { host } = makeHost({ tables: ["a", "b"], columns: { a: columns, b: columns } });
        const first = await run(host, "search_columns", { search: "c" });
        expect(first.body).toMatchObject({ total_matches: 60, offset: 0, next_offset: 50 });
        expect(first.body.tables.map((t: { columns: unknown[] }) => t.columns.length)).toEqual([
            30, 20
        ]);
        const second = await run(host, "search_columns", { search: "c", offset: 50 });
        expect(second.body.next_offset).toBeNull();
        expect(second.body.tables).toHaveLength(1);
        expect(second.body.tables[0].table).toBe("b");
        expect(second.body.tables[0].columns[0].name).toBe("c20");
    });

    it("counts the tables of all pages in total_tables", async () => {
        const columns = Array.from({ length: 30 }, (_, index) => ({ name: `c${index}` }));
        const { host } = makeHost({
            tables: ["a", "b", "c", "d"],
            columns: { a: columns, b: columns, c: columns, d: [{ name: "other" }] }
        });
        const first = await run(host, "search_columns", { search: "c" });
        expect(first.body.tables).toHaveLength(2);
        expect(first.body.total_tables).toBe(3);
    });

    it("searches only column names with the permission off", async () => {
        const { host } = makeHost({
            tables: ["a"],
            columns: {
                a: [
                    { name: "x", comment: "Time of the sample" },
                    { name: "time_utc", comment: "UTC" }
                ]
            }
        });
        const off = { ...ALL_ON, descriptions: false };
        const result = await run(host, "search_columns", { search: "time" }, off);
        expect(result.body.tables).toEqual([
            { table: "a", columns: [{ name: "time_utc", type: "Float64", nullable: true }] }
        ]);
    });

    it("gives a no-node error", async () => {
        const { host } = makeHost({ node: null });
        const calls: [string, object][] = [
            ["list_tables", {}],
            ["describe_table", { table_name: "a" }],
            ["search_columns", { search: "x" }],
            ["list_datasets", {}],
            ["list_functions", {}]
        ];
        for (const [name, args] of calls) {
            const result = await run(host, name, args);
            expect(result).toEqual({
                ok: false,
                body: {
                    error: "No Beacon node is selected. Ask the user to select a node in Studio."
                }
            });
        }
    });

    it("passes pattern and limit to datasets with default 20", async () => {
        const { host, datasetCalls } = makeHost({});
        const first = await run(host, "list_datasets", {});
        expect(datasetCalls[0]).toEqual({ pattern: null, limit: 20 });
        expect(first.body).toEqual({
            node: "IHM",
            datasets: [{ path: "a/b.nc", format: "netcdf", size: 10 }],
            limit: 20
        });
        await run(host, "list_datasets", { pattern: "**/*.nc", limit: 50 });
        expect(datasetCalls[1]).toEqual({ pattern: "**/*.nc", limit: 50 });
        const tooMany = await run(host, "list_datasets", { pattern: null, limit: 51 });
        expect(tooMany.ok).toBe(false);
    });

    it("gives strict schemas", () => {
        const { host } = makeHost({});
        for (const tool of metadataTools(host, new MetadataCache(host))) {
            const properties = Object.keys(tool.parameters.properties as object);
            expect(tool.parameters.additionalProperties).toBe(false);
            expect(tool.parameters.required).toEqual(properties);
            expect(tool.readOnly).toBe(true);
        }
    });
});

describe("get_column_values", () => {
    const STATS: AssistantPermissions = { ...ALL_ON, statistics: true };
    const STATS_SQL =
        "SELECT MIN(a) AS min, MAX(a) AS max, COUNT(*) - COUNT(a) AS nulls, COUNT(DISTINCT a) AS distinct_count FROM t";
    const TOP_SQL =
        "SELECT a AS value, COUNT(*) AS count FROM t GROUP BY a ORDER BY count DESC LIMIT 20";

    function answer(sql: string): PreviewRows {
        if (sql.includes("MIN(")) {
            return {
                columns: ["min", "max", "nulls", "distinct_count"],
                kinds: ["other", "other", "other", "other"],
                rows: [{ min: 1, max: 9, nulls: 2n, distinct_count: 3n }],
                truncated: false
            };
        }
        return {
            columns: ["value", "count"],
            kinds: ["other", "other"],
            rows: [
                { value: 5, count: 4n },
                { value: 7, count: 1n }
            ],
            truncated: false
        };
    }

    function setup(extra: FakeOptions = {}) {
        return makeHost({
            tables: ["t"],
            columns: { t: [{ name: "a" }, { name: "select" }] },
            sql: answer,
            ...extra
        });
    }

    async function runValues(
        host: StudioHost,
        args: unknown,
        approve: (request: ApprovalRequest) => Promise<boolean> = async () => true,
        permissions = STATS
    ) {
        const ctx: ToolContext = { permissions, signal: new AbortController().signal, approve };
        const outcome = await runToolCall(
            columnValuesTools(host, new MetadataCache(host)),
            { id: "c", name: "get_column_values", arguments: JSON.stringify(args) },
            ctx
        );
        return { ok: outcome.ok, body: JSON.parse(outcome.content) };
    }

    it("reads another node and names it on the approval card", async () => {
        const requests: ApprovalRequest[] = [];
        const { host, sqlNodes } = setup({
            sql: () => ({
                columns: ["min"],
                kinds: ["other"],
                rows: [{ min: 1 }],
                truncated: false
            })
        });

        const result = await runValues(
            host,
            { node: "DEV", table_name: "t", column: "a" },
            async (request) => {
                requests.push(request);
                return true;
            }
        );

        expect(result.ok).toBe(true);
        expect(result.body.node).toBe("DEV");
        expect(requests[0]).toMatchObject({ kind: "columnValues", node: "DEV" });
        expect(sqlNodes).toEqual(["DEV", "DEV"]);
    });

    it("writes the values of a date column as dates", async () => {
        const { host } = setup({
            sql: (sql) => {
                if (sql.includes("MIN(")) {
                    return {
                        columns: ["min", "max", "nulls", "distinct_count"],
                        kinds: ["date", "date", "other", "other"],
                        rows: [
                            {
                                min: 1329350400000,
                                max: 1339718400000,
                                nulls: 0n,
                                distinct_count: 2n
                            }
                        ],
                        truncated: false
                    };
                }
                return {
                    columns: ["value", "count"],
                    kinds: ["date", "other"],
                    rows: [{ value: 1329350400000, count: 4n }],
                    truncated: false
                };
            }
        });
        const result = await runValues(host, { table_name: "t", column: "a" });
        expect(result.body).toMatchObject({
            min: "2012-02-16",
            max: "2012-06-15",
            values: [{ value: "2012-02-16", count: 4 }]
        });
    });

    it("asks for approval with both statements", async () => {
        const { host } = setup();
        const requests: ApprovalRequest[] = [];
        await runValues(host, { table_name: "t", column: "a" }, async (request) => {
            requests.push(request);
            return true;
        });
        expect(requests).toEqual([
            { kind: "columnValues", node: "IHM", statements: [STATS_SQL, TOP_SQL], json: null }
        ]);
    });

    it("quotes a column name that is a write word", async () => {
        const { host } = setup();
        const requests: ApprovalRequest[] = [];
        await runValues(host, { table_name: "t", column: "select" }, async (request) => {
            requests.push(request);
            return true;
        });
        const statements = requests[0].statements;
        expect(statements[0]).toContain('MIN("select")');
        expect(statements[1]).toContain('SELECT "select" AS value');
        expect(statements[1]).toContain('GROUP BY "select"');
        for (const statement of statements) {
            expect(readOnlyReason(statement)).toBeNull();
        }
    });

    it("refuses an unknown column", async () => {
        const { host, sqlCalls } = setup();
        let asked = 0;
        const result = await runValues(host, { table_name: "t", column: "zzz" }, async () => {
            asked += 1;
            return true;
        });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(
            'Unknown column "zzz" in table "t". Call describe_table to see the columns.'
        );
        expect(asked).toBe(0);
        expect(sqlCalls).toEqual([]);
    });

    it("returns min, max, nulls and the top values", async () => {
        const { host, sqlCalls } = setup();
        const result = await runValues(host, { table_name: "t", column: "a" });
        expect(result.ok).toBe(true);
        expect(result.body).toEqual({
            node: "IHM",
            table: "t",
            column: "a",
            min: 1,
            max: 9,
            nulls: 2,
            distinct_count: 3,
            values: [
                { value: 5, count: 4 },
                { value: 7, count: 1 }
            ]
        });
        expect(sqlCalls).toEqual([STATS_SQL, TOP_SQL]);
    });

    it("cuts long values", async () => {
        const long = "x".repeat(CELL_LIMIT + 50);
        const { host } = setup({
            sql: (sql) => {
                if (sql.includes("MIN(")) {
                    return {
                        columns: [],
                        kinds: [],
                        rows: [{ min: long, max: long, nulls: 0n, distinct_count: 1n }],
                        truncated: false
                    };
                }
                return {
                    columns: [],
                    kinds: [],
                    rows: [{ value: long, count: 1n }],
                    truncated: false
                };
            }
        });
        const result = await runValues(host, { table_name: "t", column: "a" });
        expect(result.body.min).toBe("x".repeat(CELL_LIMIT) + "…");
        expect(result.body.values[0].value).toBe("x".repeat(CELL_LIMIT) + "…");
    });

    it("runs nothing after a deny", async () => {
        const { host, sqlCalls } = setup();
        const result = await runValues(host, { table_name: "t", column: "a" }, async () => false);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(DENIED_ERROR);
        expect(sqlCalls).toEqual([]);
    });

    it("refuses a run when the permission went off", async () => {
        const { host, sqlCalls } = setup();
        const result = await runValues(host, { table_name: "t", column: "a" }, undefined, ALL_ON);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("Column statistics are off in the assistant settings.");
        expect(sqlCalls).toEqual([]);
    });

    it("offers get_column_values only with the statistics permission", () => {
        const { host } = setup();
        const cache = new MetadataCache(host);
        const names = (page: string | null, permissions: AssistantPermissions) =>
            toolsForPage(
                host,
                { page: () => page } as unknown as BuilderHost,
                cache,
                permissions
            ).map((tool) => tool.name);
        for (const page of ["workbench", "map", "table", "chart", null]) {
            expect(names(page, ALL_ON)).not.toContain("get_column_values");
            expect(names(page, STATS)).toContain("get_column_values");
        }
        const tool = toolsForPage(
            host,
            { page: () => "map" } as unknown as BuilderHost,
            cache,
            STATS
        ).find((entry) => entry.name === "get_column_values");
        expect(tool?.readOnly).toBe(true);
        expect(tool?.description).toBe(
            "Read the min, max, null count and the 20 most common values of one column. The user must approve each run. Only with column statistics allowed."
        );
    });
});
