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
    const sequence = options.blocks ?? [block];
    let calls = 0;
    const builder: BuilderHost = {
        page: () => (options.page === undefined ? "workbench" : options.page),
        block: () => sequence[Math.min(calls++, sequence.length - 1)],
        builderBlock: async () => {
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
        }
    };
    return { builder, opened };
}

async function run(
    builder: BuilderHost,
    approve: (request: ApprovalRequest) => Promise<boolean> = async () => true,
    view = "map"
) {
    const ctx: ToolContext = { permissions: OFF, signal: new AbortController().signal, approve };
    const outcome = await runToolCall(
        viewTools(builder),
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
