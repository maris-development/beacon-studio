import { describe, expect, it } from "vitest";
import type {
    BuilderBlock,
    BuilderHost,
    HostNode,
    PageId,
    StudioHost,
    ViewId
} from "../../host-api";
import { MetadataCache } from "../../metadata-cache";
import { DENIED_ERROR, runToolCall, type ApprovalRequest, type ToolContext } from "../../registry";
import type { AssistantPermissions } from "../../types";
import { INCOMPLETE_ERROR, toolsForPage } from "../builder";
import { viewTools } from "../views";

const NODE: HostNode = { name: "IHM", url: "https://ihm.test" };
const COMPILED = { from: "ctd", select: [{ column: "TEMP" }] } as never;

const SCHEMA_CALLS = { count: 0 };
const FIELDS: Record<string, unknown> = {
    time: { Timestamp: ["Millisecond", null] },
    Latitude: "Float64",
    TEMP: "Float64",
    platform: "Utf8"
};
const HOST: StudioHost = {
    node: () => NODE,
    nodes: () => [NODE],
    tables: async () => ["ctd"],
    tableSchema: async () => {
        SCHEMA_CALLS.count++;
        return {
            fields: Object.entries(FIELDS).map(([name, data_type]) => ({
                name,
                data_type,
                nullable: true,
                metadata: {}
            })),
            metadata: {}
        };
    },
    datasets: async () => [],
    functions: async () => [],
    runSql: async () => ({ columns: [], kinds: [], rows: [], truncated: false })
};

const OFF: AssistantPermissions = {
    descriptions: true,
    statistics: false,
    rows: false,
    sql: false,
    ownLanguage: false,
    count: false
};

function makeBlock(overrides: Partial<BuilderBlock> = {}): BuilderBlock {
    return {
        id: "b1",
        name: "Query 1",
        mode: "builder",
        draft: null,
        coordinateColumns: null,
        compiled: COMPILED,
        node: NODE,
        sql: "",
        ...overrides
    };
}

interface Options {
    page?: PageId | null;
    reason?: string | null;
    // Blocks that block() gives on its 1st, 2nd, ... call. The last one repeats.
    blocks?: (BuilderBlock | null)[];
}

function makeBuilder(block: BuilderBlock | null, options: Options = {}) {
    const opened: ViewId[] = [];
    const charts: { blockId: string; columns: unknown }[] = [];
    const cameras: { blockId: string; camera: unknown }[] = [];
    const sequence = options.blocks ?? [block];
    let calls = 0;
    const builder: BuilderHost = {
        page: () => (options.page === undefined ? "workbench" : options.page),
        block: () => sequence[Math.min(calls++, sequence.length - 1)],
        builderBlock: async () => {
            throw new Error("not used");
        },
        tableBlock: async () => {
            throw new Error("not used");
        },
        pickTable: () => {
            throw new Error("not used");
        },
        writeDraft: () => {},
        querySql: (compiled) => `SQL of ${JSON.stringify(compiled)}`,
        countRows: async () => ({ count: 0, seconds: 0 }),
        writeSql: () => makeBlock(),
        addSqlBlock: () => makeBlock(),
        requireFilter: () => false,
        runReason: () => options.reason ?? null,
        preview: async () => {
            throw new Error("not used");
        },
        openView: async (view) => {
            opened.push(view);
        },
        setChart: (blockId, columns) => {
            charts.push({ blockId, columns });
        },
        setMapCamera: (blockId, camera) => {
            cameras.push({ blockId, camera });
        }
    };
    return { builder, opened, charts, cameras };
}

async function run(
    builder: BuilderHost,
    approve: (request: ApprovalRequest) => Promise<boolean> = async () => true,
    view = "map",
    cache: MetadataCache = new MetadataCache(HOST)
) {
    const ctx: ToolContext = { permissions: OFF, signal: new AbortController().signal, approve };
    const outcome = await runToolCall(
        viewTools(builder, cache),
        { id: "c", name: "show_view", arguments: JSON.stringify({ view }) },
        ctx
    );
    return { ok: outcome.ok, body: JSON.parse(outcome.content) };
}

describe("show_view", () => {
    it("opens the view after an approval", async () => {
        const requests: ApprovalRequest[] = [];
        const { builder, opened } = makeBuilder(makeBlock());
        const result = await run(builder, async (request) => {
            requests.push(request);
            return true;
        });
        expect(requests).toEqual([
            {
                kind: "view",
                view: "map",
                node: "IHM",
                statements: [`SQL of ${JSON.stringify(COMPILED)}`],
                json: JSON.stringify(COMPILED, null, 2)
            }
        ]);
        expect(opened).toEqual(["map"]);
        expect(result.body).toEqual({
            view: "map",
            opened: true,
            block: "Query 1",
            note: "Studio runs the query on that page. You get no rows from it."
        });
    });

    it("opens the view of a SQL block", async () => {
        const requests: ApprovalRequest[] = [];
        const block = makeBlock({ mode: "sql", compiled: null, sql: "SELECT 1" });
        const { builder, opened } = makeBuilder(block);
        await run(
            builder,
            async (request) => {
                requests.push(request);
                return true;
            },
            "table"
        );
        expect(requests[0].statements).toEqual(["SELECT 1"]);
        expect(requests[0].json).toBeNull();
        expect(opened).toEqual(["table"]);
    });

    it("returns the deny error", async () => {
        const { builder, opened } = makeBuilder(makeBlock());
        const result = await run(builder, async () => false);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(DENIED_ERROR);
        expect(opened).toEqual([]);
    });

    it("does nothing for the open view", async () => {
        let asked = false;
        const { builder, opened } = makeBuilder(makeBlock(), { page: "map" });
        const result = await run(builder, async () => {
            asked = true;
            return true;
        });
        expect(asked).toBe(false);
        expect(opened).toEqual([]);
        expect(result.body).toEqual({
            view: "map",
            opened: false,
            note: "The view is already open."
        });
    });

    it("gives the run reason and asks nothing", async () => {
        let asked = false;
        const { builder, opened } = makeBuilder(makeBlock(), { reason: "Add a filter first." });
        const result = await run(builder, async () => {
            asked = true;
            return true;
        });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("Add a filter first.");
        expect(asked).toBe(false);
        expect(opened).toEqual([]);
    });

    it("refuses an incomplete query", async () => {
        const { builder } = makeBuilder(makeBlock({ compiled: null }));
        const result = await run(builder);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(INCOMPLETE_ERROR);
    });

    it("refuses with no block", async () => {
        const { builder } = makeBuilder(null);
        const result = await run(builder);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("No query block is open.");
    });

    it("refuses when the block changed after the approval", async () => {
        const { builder, opened } = makeBuilder(null, {
            blocks: [makeBlock(), makeBlock({ id: "b2" })]
        });
        const result = await run(builder);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("The active block changed. Call get_query again.");
        expect(opened).toEqual([]);
    });

    it("refuses when no page is open", async () => {
        const { builder } = makeBuilder(makeBlock(), { page: null });
        const result = await run(builder);
        expect(result.ok).toBe(false);
    });
});

describe("toolsForPage", () => {
    const host = {} as StudioHost;

    it("has show_view on every page", () => {
        for (const page of ["workbench", "map", "table", "chart"] as const) {
            const { builder } = makeBuilder(makeBlock(), { page });
            const names = toolsForPage(host, builder, new MetadataCache(host), OFF).map(
                (tool) => tool.name
            );
            expect(names).toContain("show_view");
        }
        const { builder } = makeBuilder(makeBlock(), { page: null });
        const names = toolsForPage(host, builder, new MetadataCache(host), OFF).map(
            (tool) => tool.name
        );
        expect(names).not.toContain("show_view");
    });
});

const NO_PERMISSIONS = OFF;

function selected(...names: string[]): BuilderBlock {
    return makeBlock({
        draft: {
            tableName: "ctd",
            selectedFields: names.map((name) => ({ name, type: "Float64", selected_filters: [] })),
            outputFormat: "arrow"
        } as never
    });
}

async function call(
    builder: BuilderHost,
    name: string,
    args: Record<string, unknown>
): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    const ctx: ToolContext = {
        permissions: NO_PERMISSIONS,
        signal: new AbortController().signal,
        approve: async () => true
    };
    const tools = toolsForPage(HOST, builder, new MetadataCache(HOST), OFF);
    const outcome = await runToolCall(
        tools,
        { id: "c", name, arguments: JSON.stringify(args) },
        ctx
    );
    return { ok: outcome.ok, body: JSON.parse(outcome.content) };
}

function names(builder: BuilderHost): string[] {
    return toolsForPage(HOST, builder, new MetadataCache(HOST), OFF).map((tool) => tool.name);
}

describe("view tools by page", () => {
    it("set_chart only on the chart page", () => {
        for (const page of ["workbench", "map", "table", "chart"] as const) {
            const { builder } = makeBuilder(makeBlock(), { page });
            expect(names(builder).includes("set_chart")).toBe(page === "chart");
        }
    });

    it("set_map_view only on the map page", () => {
        for (const page of ["workbench", "map", "table", "chart"] as const) {
            const { builder } = makeBuilder(makeBlock(), { page });
            expect(names(builder).includes("set_map_view")).toBe(page === "map");
        }
    });
});

describe("set_chart", () => {
    const chartPage = { page: "chart" } as const;

    it("sets the chart columns", async () => {
        const { builder, charts } = makeBuilder(selected("time", "Latitude", "TEMP"), chartPage);
        const result = await call(builder, "set_chart", {
            x: "TIME",
            y: "latitude",
            color: "temp"
        });
        expect(result.ok).toBe(true);
        expect(charts).toEqual([
            { blockId: "b1", columns: { x: "time", y: "Latitude", color: "TEMP" } }
        ]);
    });

    it("refuses a column that the query does not select", async () => {
        const { builder, charts } = makeBuilder(selected("time", "Latitude"), chartPage);
        const result = await call(builder, "set_chart", { x: "time", y: "TEMP", color: null });
        expect(result.ok).toBe(false);
        expect(String(result.body.error)).toContain("time, Latitude");
        expect(charts).toEqual([]);
    });

    it("refuses a text column on an axis", async () => {
        const text =
            "The X and Y columns must hold numbers or times. Use a text column only as the colour.";
        const block = selected("time", "Latitude", "platform");
        const first = makeBuilder(block, chartPage);
        const onX = await call(first.builder, "set_chart", {
            x: "platform",
            y: "Latitude",
            color: null
        });
        expect(onX.body.error).toBe(text);
        const second = makeBuilder(block, chartPage);
        const onY = await call(second.builder, "set_chart", {
            x: "time",
            y: "platform",
            color: null
        });
        expect(onY.body.error).toBe(text);
        const third = makeBuilder(block, chartPage);
        const colour = await call(third.builder, "set_chart", {
            x: "time",
            y: "Latitude",
            color: "platform"
        });
        expect(colour.ok).toBe(true);
        expect(third.charts).toHaveLength(1);
    });

    it("passes the columns of a SQL block unchecked", async () => {
        const before = SCHEMA_CALLS.count;
        const block = makeBlock({ mode: "sql", compiled: null, sql: "SELECT 1" });
        const { builder, charts } = makeBuilder(block, chartPage);
        const result = await call(builder, "set_chart", { x: "a", y: "b", color: null });
        expect(result.ok).toBe(true);
        expect(result.body.note).toBe(
            "The columns are not checked. The chart ignores a column that the result does not hold."
        );
        expect(charts).toEqual([{ blockId: "b1", columns: { x: "a", y: "b", color: null } }]);
        expect(SCHEMA_CALLS.count).toBe(before);
    });

    it("passes a builder block with no draft but a query unchecked", async () => {
        const before = SCHEMA_CALLS.count;
        const { builder, charts } = makeBuilder(makeBlock({ draft: null }), chartPage);
        const result = await call(builder, "set_chart", { x: "a", y: "b", color: null });
        expect(result.ok).toBe(true);
        expect(result.body.note).toContain("not checked");
        expect(charts).toHaveLength(1);
        expect(SCHEMA_CALLS.count).toBe(before);
    });

    it("keeps the incomplete error for a block with no draft and no query", async () => {
        const { builder, charts } = makeBuilder(
            makeBlock({ draft: null, compiled: null }),
            chartPage
        );
        const result = await call(builder, "set_chart", { x: "a", y: "b", color: null });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(INCOMPLETE_ERROR);
        expect(charts).toEqual([]);
    });
});

describe("set_map_view", () => {
    const mapPage = { page: "map" } as const;

    it("moves the map", async () => {
        const { builder, cameras } = makeBuilder(makeBlock(), mapPage);
        const result = await call(builder, "set_map_view", { center: [4, 54], zoom: 5 });
        expect(result.ok).toBe(true);
        expect(cameras).toEqual([{ blockId: "b1", camera: { center: [4, 54], zoom: 5 } }]);
    });

    it("refuses a camera out of range", async () => {
        const cases: [Record<string, unknown>, string][] = [
            [{ center: [181, 0], zoom: 5 }, "-180"],
            [{ center: [0, 86], zoom: 5 }, "85.0511"],
            [{ center: [0, 0], zoom: 23 }, "22"]
        ];
        for (const [args, text] of cases) {
            const { builder, cameras } = makeBuilder(makeBlock(), mapPage);
            const result = await call(builder, "set_map_view", args);
            expect(result.ok).toBe(false);
            expect(String(result.body.error)).toContain(text);
            expect(cameras).toEqual([]);
        }
    });
});
