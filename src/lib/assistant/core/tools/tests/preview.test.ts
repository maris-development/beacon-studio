import { describe, expect, it } from "vitest";
import type {
    BuilderBlock,
    BuilderHost,
    HostNode,
    PageId,
    PreviewRows,
    StudioHost
} from "../../host-api";
import { MetadataCache } from "../../metadata-cache";
import { DENIED_ERROR, runToolCall, type ApprovalRequest, type ToolContext } from "../../registry";
import type { AssistantPermissions } from "../../types";
import { INCOMPLETE_ERROR, toolsForPage } from "../builder";
import { previewTools } from "../preview";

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

const RESULT: PreviewRows = {
    columns: ["TEMP", "name"],
    rows: [
        { TEMP: 3, name: "a" },
        { TEMP: 1, name: null }
    ],
    kinds: ["other", "other"],
    truncated: false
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
    preview?: BuilderHost["preview"];
}

function makeBuilder(block: BuilderBlock | null, options: Options = {}) {
    const previews: string[] = [];
    const builder: BuilderHost = {
        page: () => options.page ?? "workbench",
        block: () => block,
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
        preview: (id, signal) => {
            previews.push(id);
            if (options.preview) {
                return options.preview(id, signal);
            }
            return Promise.resolve(RESULT);
        },
        openView: async () => {},
        setChart: () => {},
        setMapCamera: () => {}
    };
    return { builder, previews };
}

async function run(
    builder: BuilderHost,
    permissions: AssistantPermissions,
    approve: (request: ApprovalRequest) => Promise<boolean> = async () => true
) {
    const ctx: ToolContext = { permissions, signal: new AbortController().signal, approve };
    const outcome = await runToolCall(
        previewTools(builder),
        { id: "c", name: "preview_query", arguments: "{}" },
        ctx
    );
    return { ok: outcome.ok, body: JSON.parse(outcome.content) };
}

describe("preview_query", () => {
    it("asks for approval with the SQL and the JSON", async () => {
        const requests: ApprovalRequest[] = [];
        const approve = async (request: ApprovalRequest) => {
            requests.push(request);
            return true;
        };
        const { builder } = makeBuilder(makeBlock());
        await run(builder, OFF, approve);
        expect(requests).toEqual([
            {
                kind: "preview",
                node: "IHM",
                statements: [`SQL of ${JSON.stringify(COMPILED)}`],
                json: JSON.stringify(COMPILED, null, 2)
            }
        ]);
        const sqlBlock = makeBlock({ mode: "sql", compiled: null, sql: "SELECT 1" });
        await run(makeBuilder(sqlBlock).builder, OFF, approve);
        expect(requests[1]).toEqual({
            kind: "preview",
            node: "IHM",
            statements: ["SELECT 1"],
            json: null
        });
    });

    it("runs nothing after a deny", async () => {
        const { builder, previews } = makeBuilder(makeBlock());
        const result = await run(builder, OFF, async () => false);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(DENIED_ERROR);
        expect(previews).toEqual([]);
    });

    it("refuses when Run is blocked", async () => {
        let asked = 0;
        const { builder, previews } = makeBuilder(makeBlock(), { reason: "Add a filter first." });
        const result = await run(builder, OFF, async () => {
            asked += 1;
            return true;
        });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe("Add a filter first.");
        expect(asked).toBe(0);
        expect(previews).toEqual([]);
    });

    it("refuses an incomplete builder query", async () => {
        const { builder } = makeBuilder(makeBlock({ compiled: null }));
        const result = await run(builder, OFF);
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(INCOMPLETE_ERROR);
    });

    it("returns the row count and the columns only", async () => {
        const { builder } = makeBuilder(makeBlock());
        const result = await run(builder, OFF);
        expect(result.ok).toBe(true);
        expect(result.body).toEqual({ row_count: 2, truncated: false, columns: ["TEMP", "name"] });
        expect("summaries" in result.body).toBe(false);
        expect("rows" in result.body).toBe(false);
    });

    it("passes the column kinds to the summary", async () => {
        const { builder } = makeBuilder(makeBlock(), {
            preview: async () => ({
                columns: ["d"],
                kinds: ["date"],
                rows: [{ d: 1329350400000 }],
                truncated: false
            })
        });
        const result = await run(builder, { ...OFF, statistics: true, rows: true });
        expect(result.body.summaries).toEqual([
            { name: "d", min: "2012-02-16", max: "2012-02-16", nulls: 0 }
        ]);
        expect(result.body.rows).toEqual([{ d: "2012-02-16" }]);
    });

    it("adds summaries with the statistics permission", async () => {
        const { builder } = makeBuilder(makeBlock());
        const result = await run(builder, { ...OFF, statistics: true });
        expect(result.body.summaries).toEqual([
            { name: "TEMP", min: 1, max: 3, nulls: 0 },
            { name: "name", min: "a", max: "a", nulls: 1 }
        ]);
        expect("rows" in result.body).toBe(false);
    });

    it("adds rows with the rows permission", async () => {
        const { builder } = makeBuilder(makeBlock());
        const result = await run(builder, { ...OFF, rows: true });
        expect(result.body.rows).toEqual(RESULT.rows);
        expect("summaries" in result.body).toBe(false);
    });

    it("reads the permissions after the run", async () => {
        const permissions = { ...OFF };
        const { builder } = makeBuilder(makeBlock(), {
            preview: async () => {
                permissions.rows = true;
                permissions.statistics = true;
                return RESULT;
            }
        });
        const result = await run(builder, permissions);
        expect(result.body.rows).toHaveLength(2);
        expect(result.body.summaries).toHaveLength(2);
    });

    it("offers preview_query on the workbench only", () => {
        const host = {
            node: () => NODE,
            nodes: () => [NODE],
            tables: async () => [],
            tableSchema: async () => ({}),
            datasets: async () => [],
            functions: async () => [],
            runSql: async () => ({ columns: [], kinds: [], rows: [], truncated: false })
        } as StudioHost;
        const names = (page: PageId) =>
            toolsForPage(
                host,
                makeBuilder(makeBlock(), { page }).builder,
                new MetadataCache(host),
                OFF
            ).map((tool) => tool.name);
        expect(names("workbench")).toContain("preview_query");
        expect(names("map")).not.toContain("preview_query");
    });
});
