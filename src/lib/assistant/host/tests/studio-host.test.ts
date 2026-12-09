// Mocked modules: `makeBeaconClient` of @/beacon-api/client gives a fake batch source. jsdom gives the storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DateDay, Dictionary, Int32, TimestampMillisecond, Utf8 } from "apache-arrow";
import { SQLQueryBuilder } from "@/beacon-api/query";
import { getSettings, setSetting } from "@/stores/settings";
import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
import { compileDraft, makeEmptyDraft, type QueryDraft } from "@/query/draft";
import { addNode, getNodes, removeNode, selectNode } from "@/services/beacon-node";
import { setActivePage, type ActivePage } from "@/stores/active-page.svelte";
import { queryStore, type DatasetEntry } from "@/stores/query-store.svelte";
import { queryBlocks, setActiveBlockId } from "@/stores/query-blocks";
import { snapshotNode } from "@/stores/stored-query";
import { MetadataCache } from "../../core/metadata-cache";
import { ToolError } from "../../core/tool-contract";
import { NODE_GONE_ERROR, SQL_BLOCK_ERROR } from "../../core/tool-errors";
import { viewTools } from "../../core/tools/views";
import { chartWithColumns } from "../view-state";
import { activePageId, studioBuilder, studioHost } from "../studio-host";

const fake = vi.hoisted(() => {
    const state = {
        requests: [] as { url: string; sql: string; query: unknown }[],
        count: 42n as unknown,
        // Not null: the batch holds these rows, with a column x.
        rows: null as null | Record<string, unknown>[],
        // Null sends one count batch. A function replaces the answer of the node.
        answer: null as null | ((signal: AbortSignal) => Promise<never>),
        // Not null: these fields replace the one field of the batch.
        fields: null as null | { name: string; type: unknown }[]
    };
    return state;
});

vi.mock("@/beacon-api/client", async (importOriginal) => {
    const original = await importOriginal<typeof import("@/beacon-api/client")>();
    return {
        ...original,
        makeBeaconClient: (node: { url: string }) => ({
            async functions() {
                return [{ name: "abs", node: node.url }];
            },
            async queryBatches(query: { sql: string }, signal: AbortSignal) {
                fake.requests.push({ url: node.url, sql: query.sql, query });
                if (fake.answer) {
                    return fake.answer(signal);
                }
                const batch = {
                    schema: {
                        fields: fake.fields ?? [{ name: fake.rows ? "x" : "count", type: "Int64" }]
                    },
                    toArray: () => fake.rows ?? [{ count: fake.count }]
                };
                return {
                    queryId: null,
                    batches: (async function* () {
                        yield batch;
                    })()
                };
            }
        })
    };
});

const navigation = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));

vi.mock("$app/navigation", () => ({ goto: navigation.goto }));
vi.mock("$app/paths", () => ({ resolve: (path: string) => path }));

const PAGE_ERROR = "Open the Data Explorer (/queries/workbench) to change the query.";

const FILTERED: QueryDraft = {
    tableName: "t",
    selectedFields: [
        {
            name: "x",
            type: "Float64",
            selected_filters: [
                { label: "x", filter_value: { type: "range_numeric", min: 1, max: 5 } }
            ]
        }
    ],
    outputFormat: "csv"
} as QueryDraft;

const DRAFT: QueryDraft = {
    tableName: "t",
    selectedFields: [{ name: "x", type: "Float64", selected_filters: [] }],
    outputFormat: "csv"
};

let workspace: QueryWorkspace;
const clears: Array<() => void> = [];

function attach(
    page: "workbench" | "map" | "chart" = "workbench",
    applyView?: ActivePage["applyView"]
) {
    clears.push(setActivePage({ page, workspace, applyView }));
}

function addStudioNode() {
    const node = addNode({ name: "IHM", url: "https://ihm.test" });
    selectNode(node.id);
    return node;
}

describe("studioBuilder", () => {
    beforeEach(() => {
        for (const node of getNodes()) removeNode(node.id);
        queryBlocks.clear();
        setActiveBlockId(null);
        workspace = new QueryWorkspace();
    });

    afterEach(() => {
        for (const clear of clears.splice(0)) clear();
        workspace.destroy();
    });

    it("gives no block without a page", () => {
        workspace.addBlock();
        expect(studioBuilder.page()).toBeNull();
        expect(activePageId()).toBeNull();
        expect(studioBuilder.block()).toBeNull();
    });

    it("block() reads the map page", () => {
        const added = workspace.addBlock("Query M");
        attach("map");
        expect(studioBuilder.page()).toBe("map");
        expect(activePageId()).toBe("map");
        expect(studioBuilder.block()?.id).toBe(added.id);
    });

    it("keeps the writes on the workbench", () => {
        const added = workspace.addBlock();
        attach("map");
        expect(() => studioBuilder.writeSql(added.id, "SELECT 1")).toThrow(ToolError);
        expect(() => studioBuilder.addSqlBlock("SELECT 1", null, null)).toThrow(ToolError);
    });

    async function filledOnWorkbench() {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, FILTERED);
        for (const clear of clears.splice(0)) clear();
        attach("map");
        return block;
    }

    it("runReason reads the map page", async () => {
        const block = await filledOnWorkbench();
        expect(studioBuilder.runReason(block.id)).toBeNull();
    });

    it("show_view gives the run of the result page", async () => {
        await filledOnWorkbench();
        navigation.goto.mockClear();
        const entry = { rowCount: 5, warnings: ["limit_reached"] } as unknown as DatasetEntry;
        const nextRun = vi.spyOn(queryStore, "nextRun").mockResolvedValue({ entry });
        const tool = viewTools(studioBuilder, new MetadataCache(studioHost))[0];
        const requests: unknown[] = [];
        const ctx = {
            permissions: {} as never,
            signal: new AbortController().signal,
            approve: async (request: unknown) => {
                requests.push(request);
                return true;
            }
        };
        const result = await tool.run({ view: "table" }, ctx);
        expect(requests).toHaveLength(0);
        expect(navigation.goto).toHaveBeenCalledWith("/visualisations/table-explorer");
        expect(result).toMatchObject({ view: "table", status: "limit_reached", rowCount: 5 });
        nextRun.mockRestore();
    });

    it("setChart calls applyView of the chart page", async () => {
        const block = workspace.addBlock();
        const calls: { blockId: string; view: unknown }[] = [];
        attach("chart", (blockId, view) => {
            calls.push({ blockId, view });
        });
        const columns = { x: "a", y: "b", color: null };
        studioBuilder.setChart(block.id, columns);
        expect(calls).toHaveLength(1);
        expect(calls[0].blockId).toBe(block.id);
        const view = calls[0].view as ReturnType<typeof chartWithColumns>;
        expect(view.plots[0].x.column).toBe("a");
        expect(view.plots[0].y.column).toBe("b");
    });

    it("setChart refuses another block", () => {
        workspace.addBlock();
        attach("chart", () => {});
        expect(() => studioBuilder.setChart("other", { x: "a", y: "b", color: null })).toThrow(
            "Open the chart view first: call show_view."
        );
    });

    it("setMapCamera refuses another page", () => {
        const block = workspace.addBlock();
        const calls: unknown[] = [];
        attach("chart", (_id, view) => {
            calls.push(view);
        });
        expect(() => studioBuilder.setMapCamera(block.id, { center: [0, 0], zoom: 1 })).toThrow(
            "Open the map view first: call show_view."
        );
        expect(calls).toEqual([]);
    });

    it("setMapCamera refuses a page without applyView", () => {
        const block = workspace.addBlock();
        attach("map");
        expect(() => studioBuilder.setMapCamera(block.id, { center: [0, 0], zoom: 1 })).toThrow(
            ToolError
        );
    });

    it("openView navigates to the view", async () => {
        navigation.goto.mockClear();
        await studioBuilder.openView("table");
        expect(navigation.goto).toHaveBeenCalledWith("/visualisations/table-explorer");
        await studioBuilder.openView("map");
        expect(navigation.goto).toHaveBeenLastCalledWith("/visualisations/map-viewer");
        await studioBuilder.openView("chart");
        expect(navigation.goto).toHaveBeenLastCalledWith("/visualisations/chart-explorer");
    });

    it("gives the node of the active block on the chart page", async () => {
        const selected = addStudioNode();
        const other = addNode({ name: "DEV", url: "https://dev.test" });
        selectNode(selected.id);
        const added = workspace.addBlock("Query A");
        await workspace.setBlockNode(added.id, other);
        attach("chart", () => {});

        expect(studioHost.node()).toEqual({ name: "DEV", url: "https://dev.test" });
        expect(studioHost.nodes().map((node) => node.name)).toEqual(["IHM", "DEV"]);
    });

    it("gives the selected node without a page", () => {
        addStudioNode();

        expect(studioHost.node()).toEqual({ name: "IHM", url: "https://ihm.test" });
    });

    it("reads the active block", async () => {
        const node = addStudioNode();
        const added = workspace.addBlock("Query A");
        await workspace.setBlockNode(added.id, node);
        attach();

        expect(studioBuilder.page()).toBe("workbench");
        expect(studioBuilder.block()).toEqual({
            id: added.id,
            name: "Query A",
            mode: "builder",
            draft: makeEmptyDraft(),
            coordinateColumns: null,
            compiled: null,
            node: { name: "IHM", url: "https://ihm.test" },
            sql: ""
        });
        expect(studioHost.node()).toEqual({ name: "IHM", url: "https://ihm.test" });
    });

    it("adds a builder block next to a SQL block", async () => {
        addStudioNode();
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockMode(sqlBlock.id, "sql");
        workspace.updateBlockSql(sqlBlock.id, "SELECT 1");
        attach();

        const block = await studioBuilder.tableBlock(null, null);

        expect(block.id).not.toBe(sqlBlock.id);
        expect(block.mode).toBe("builder");
        expect(block.node).toEqual({ name: "IHM", url: "https://ihm.test" });
        expect(workspace.activeBlockId).toBe(block.id);
        expect(queryBlocks.find(sqlBlock.id)?.sql).toBe("SELECT 1");
    });

    it("writes the draft into the active block", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);

        studioBuilder.writeDraft(block.id, DRAFT);

        expect(workspace.activeBlock?.draft).toEqual(DRAFT);
        expect(workspace.activeBlock?.compiled).not.toBeNull();
    });

    it("gives the compiled query of the block", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, DRAFT);

        const read = studioBuilder.block();
        expect(read?.compiled).not.toBeNull();
        expect(read?.compiled).toEqual(workspace.activeBlock?.compiled);
        expect(read?.compiled).not.toBe(workspace.activeBlock?.compiled);
    });

    it("converts the query like the SQL tab", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, DRAFT);

        const compiled = workspace.activeBlock!.compiled!;
        expect(studioBuilder.querySql(compiled)).toBe(SQLQueryBuilder.toSQL(compiled));
    });

    it("refuses a write after the active block changed", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        workspace.addBlock();

        expect(() => studioBuilder.writeDraft(block.id, DRAFT)).toThrow(ToolError);
        expect(() => studioBuilder.writeDraft(block.id, DRAFT)).toThrow(
            "The active block changed. Call get_query again."
        );
    });

    it("gives the page error after the workbench detaches", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        for (const clear of clears.splice(0)) clear();
        const count = queryBlocks.all().length;
        const draft = JSON.stringify(workspace.activeBlock?.draft);

        expect(() => studioBuilder.writeDraft(block.id, DRAFT)).toThrow(PAGE_ERROR);
        await expect(studioBuilder.builderBlock()).rejects.toThrow(PAGE_ERROR);
        await expect(studioBuilder.tableBlock(null, null)).rejects.toThrow(PAGE_ERROR);
        expect(() => studioBuilder.pickTable(block.id, "t")).toThrow(PAGE_ERROR);
        expect(queryBlocks.all()).toHaveLength(count);
        expect(workspace.activeBlockId).toBe(block.id);
        expect(JSON.stringify(workspace.activeBlock?.draft)).toBe(draft);
    });

    describe("targetBlock", () => {
        const IHM = { name: "IHM", url: "https://ihm.test" };

        async function tableBlockOn(table: string) {
            const block = await studioBuilder.tableBlock(null, null);
            return studioBuilder.pickTable(block.id, table);
        }

        it("makes the block of the chat active again", async () => {
            addStudioNode();
            attach();
            const chatBlock = await tableBlockOn("t");
            workspace.addBlock();
            const count = queryBlocks.all().length;

            const block = await studioBuilder.targetBlock({
                blockId: chatBlock.id,
                node: IHM,
                mode: "builder",
                table: "t"
            });

            expect(block.id).toBe(chatBlock.id);
            expect(workspace.activeBlockId).toBe(chatBlock.id);
            expect(queryBlocks.all()).toHaveLength(count);
        });

        it("adds a block when the user changed the table", async () => {
            addStudioNode();
            attach();
            const chatBlock = await tableBlockOn("t");
            studioBuilder.pickTable(chatBlock.id, "u");

            const block = await studioBuilder.targetBlock({
                blockId: chatBlock.id,
                node: IHM,
                mode: "builder",
                table: "t"
            });

            expect(block.id).not.toBe(chatBlock.id);
            expect(block.node).toEqual(IHM);
            expect(block.draft?.tableName).toBe("t");
            expect(queryBlocks.find(chatBlock.id)?.draft?.tableName).toBe("u");
        });

        it("adds a block when the block is gone", async () => {
            addStudioNode();
            attach();

            const block = await studioBuilder.targetBlock({
                blockId: "gone",
                node: IHM,
                mode: "builder",
                table: "t"
            });

            expect(workspace.activeBlockId).toBe(block.id);
            expect(block.node).toEqual(IHM);
            expect(block.draft?.tableName).toBe("t");
        });

        it("makes a SQL block active again, or adds an empty one", async () => {
            addStudioNode();
            attach();
            const sqlBlock = workspace.addBlock();
            await workspace.setBlockMode(sqlBlock.id, "sql");
            await workspace.setBlockNode(sqlBlock.id, getNodes()[0]);
            workspace.addBlock();

            const same = await studioBuilder.targetBlock({
                blockId: sqlBlock.id,
                node: IHM,
                mode: "sql"
            });
            expect(same.id).toBe(sqlBlock.id);

            const added = await studioBuilder.targetBlock({
                blockId: "gone",
                node: IHM,
                mode: "sql"
            });
            expect(added.id).not.toBe(sqlBlock.id);
            expect(added.mode).toBe("sql");
            expect(added.sql).toBe("");
            expect(added.node).toEqual(IHM);
        });

        it("refuses a node that Studio no longer holds", async () => {
            addStudioNode();
            attach();
            const count = queryBlocks.all().length;

            await expect(
                studioBuilder.targetBlock({
                    blockId: "gone",
                    node: { name: "Old", url: "https://old.test" },
                    mode: "builder",
                    table: "t"
                })
            ).rejects.toThrow(NODE_GONE_ERROR);
            expect(queryBlocks.all()).toHaveLength(count);
        });

        it("works only on the workbench", async () => {
            addStudioNode();
            attach("map");

            await expect(
                studioBuilder.targetBlock({
                    blockId: "gone",
                    node: IHM,
                    mode: "builder",
                    table: "t"
                })
            ).rejects.toThrow(PAGE_ERROR);
        });
    });

    it("keeps the node of the SQL block for a new builder block", async () => {
        const nodeA = addStudioNode();
        const nodeB = addNode({ name: "Other", url: "https://other.test" });
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockNode(sqlBlock.id, nodeB);
        await workspace.setBlockMode(sqlBlock.id, "sql");
        selectNode(nodeA.id);
        attach();

        const block = await studioBuilder.tableBlock(null, null);

        expect(block.id).not.toBe(sqlBlock.id);
        expect(block.node).toEqual({ name: "Other", url: "https://other.test" });
    });

    it("tableBlock adds a block on another node and keeps the old block", async () => {
        const nodeA = addStudioNode();
        addNode({ name: "Other", url: "https://other.test" });
        const first = workspace.addBlock();
        await workspace.setBlockNode(first.id, nodeA);
        attach();
        studioBuilder.writeDraft(first.id, DRAFT);
        const count = queryBlocks.all().length;

        const other = { name: "Other", url: "https://other.test" };
        const block = await studioBuilder.tableBlock(other, "CTD on Other");

        expect(block.name).toBe("CTD on Other");
        expect(block.id).not.toBe(first.id);
        expect(block.node).toEqual({ name: "Other", url: "https://other.test" });
        expect(workspace.activeBlockId).toBe(block.id);
        expect(queryBlocks.all()).toHaveLength(count + 1);
        expect(queryBlocks.find(first.id)?.draft).toEqual(DRAFT);
        expect(queryBlocks.find(first.id)?.node.url).toBe("https://ihm.test");
    });

    it("tableBlock keeps the block of the same node", async () => {
        const nodeA = addStudioNode();
        const first = workspace.addBlock();
        await workspace.setBlockNode(first.id, nodeA);
        attach();
        const count = queryBlocks.all().length;

        const block = await studioBuilder.tableBlock(
            { name: "IHM", url: "https://IHM.test/" },
            null
        );

        expect(block.id).toBe(first.id);
        expect(queryBlocks.all()).toHaveLength(count);
    });

    it("tableBlock gives a block with no node the asked node", async () => {
        addStudioNode();
        const other = addNode({ name: "Other", url: "https://other.test" });
        const first = workspace.addBlock();
        attach();
        const count = queryBlocks.all().length;

        const block = await studioBuilder.tableBlock({ name: other.name, url: other.url }, null);

        expect(block.id).toBe(first.id);
        expect(block.node).toEqual({ name: "Other", url: "https://other.test" });
        expect(queryBlocks.all()).toHaveLength(count);
    });

    it("tableBlock refuses a node that left Studio", async () => {
        addStudioNode();
        workspace.addBlock();
        attach();
        const count = queryBlocks.all().length;

        await expect(
            studioBuilder.tableBlock({ name: "Gone", url: "https://gone.test" }, null)
        ).rejects.toThrow("The node is no longer in Studio.");
        expect(queryBlocks.all()).toHaveLength(count);
    });

    it("tableBlock adds no block when Studio has no node", async () => {
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockMode(sqlBlock.id, "sql");
        attach();
        const count = queryBlocks.all().length;

        await expect(studioBuilder.tableBlock(null, null)).rejects.toThrow(
            "No Beacon node is selected. Ask the user to select a node in Studio."
        );
        expect(queryBlocks.all()).toHaveLength(count);
    });

    it("pickTable drops the coordinate pair and the result link", async () => {
        const node = addStudioNode();
        const first = workspace.addBlock();
        await workspace.setBlockNode(first.id, node);
        attach();
        studioBuilder.writeDraft(first.id, DRAFT);
        queryBlocks.update(first.id, {
            coordinateColumns: { latitude: "lat", longitude: "lon" },
            datasetKey: "old"
        });

        const picked = studioBuilder.pickTable(first.id, "argo");

        expect(picked.id).toBe(first.id);
        expect(picked.draft?.tableName).toBe("argo");
        expect(picked.draft?.selectedFields).toEqual([]);
        expect(picked.coordinateColumns).toBeNull();
        expect(picked.compiled).toBeNull();
        expect(queryBlocks.find(first.id)?.coordinateColumns).toBeNull();
        expect(queryBlocks.find(first.id)?.datasetKey).toBeNull();
    });

    it("pickTable refuses another block", async () => {
        addStudioNode();
        attach();
        await studioBuilder.tableBlock(null, null);

        expect(() => studioBuilder.pickTable("gone", "argo")).toThrow(
            "The active block changed. Call get_query again."
        );
    });

    it("builderBlock on a SQL block adds no block", async () => {
        addStudioNode();
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockMode(sqlBlock.id, "sql");
        attach();
        const count = queryBlocks.all().length;

        await expect(studioBuilder.builderBlock()).rejects.toThrow(SQL_BLOCK_ERROR);
        expect(queryBlocks.all()).toHaveLength(count);
        expect(workspace.activeBlockId).toBe(sqlBlock.id);
    });

    it("builderBlock with no block adds no block", async () => {
        addStudioNode();
        queryBlocks.clear();
        attach();
        expect(workspace.activeBlock).toBeNull();

        await expect(studioBuilder.builderBlock()).rejects.toThrow(
            "No table is selected. Call set_table first."
        );
        expect(queryBlocks.all()).toHaveLength(0);
    });

    it("writes SQL into a SQL block", async () => {
        addStudioNode();
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockMode(sqlBlock.id, "sql");
        queryBlocks.update(sqlBlock.id, { datasetKey: "old" });
        attach();

        const written = studioBuilder.writeSql(sqlBlock.id, "SELECT 1");

        expect(queryBlocks.find(sqlBlock.id)?.sql).toBe("SELECT 1");
        expect(queryBlocks.find(sqlBlock.id)?.datasetKey).toBeNull();
        expect(written.sql).toBe("SELECT 1");
    });

    it("refuses to write SQL into a builder block", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);

        expect(() => studioBuilder.writeSql(block.id, "SELECT 1")).toThrow(
            "The block is not a SQL block. Call get_query again."
        );
    });

    it("refuses a block that is gone", () => {
        addStudioNode();
        workspace.addBlock();
        attach();

        expect(() => studioBuilder.writeSql("gone", "SELECT 1")).toThrow(
            "The active block changed. Call get_query again."
        );
    });

    it("adds a SQL block and selects it", async () => {
        addStudioNode();
        const first = workspace.addBlock();
        attach();
        const count = queryBlocks.all().length;

        const block = studioBuilder.addSqlBlock("SELECT 1", null, null);

        expect(queryBlocks.all()).toHaveLength(count + 1);
        expect(block.id).not.toBe(first.id);
        expect(workspace.activeBlockId).toBe(block.id);
        expect(block.mode).toBe("sql");
        expect(block.sql).toBe("SELECT 1");
    });

    it("a new SQL block takes the node of the active block", async () => {
        const nodeA = addStudioNode();
        const nodeB = addNode({ name: "Other", url: "https://other.test" });
        const first = workspace.addBlock();
        await workspace.setBlockNode(first.id, nodeA);
        selectNode(nodeB.id);
        attach();

        const block = studioBuilder.addSqlBlock("SELECT 1", null, null);

        expect(block.node).toEqual({ name: "IHM", url: "https://ihm.test" });
        expect(queryBlocks.find(block.id)?.node.url).toBe("https://ihm.test");
    });

    it("a new SQL block takes the named node", async () => {
        const nodeA = addStudioNode();
        addNode({ name: "Other", url: "https://other.test" });
        const first = workspace.addBlock();
        await workspace.setBlockNode(first.id, nodeA);
        attach();

        const other = { name: "Other", url: "https://other.test" };
        const block = studioBuilder.addSqlBlock("SELECT 1", other, "Argo per year");

        expect(block.node).toEqual(other);
        expect(block.name).toBe("Argo per year");
    });

    it("the builder block keeps its draft", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, DRAFT);

        studioBuilder.addSqlBlock("SELECT 1", null, null);

        expect(queryBlocks.find(block.id)?.draft).toEqual(DRAFT);
    });

    it("block() maps the SQL text", async () => {
        addStudioNode();
        attach();
        const builder = await studioBuilder.tableBlock(null, null);
        expect(studioBuilder.block()?.sql).toBe("");

        studioBuilder.addSqlBlock("SELECT 1", null, null);

        expect(studioBuilder.block()?.id).not.toBe(builder.id);
        expect(studioBuilder.block()?.sql).toBe("SELECT 1");
    });

    it("asks for a node when Studio has none", async () => {
        workspace.addBlock();
        attach();

        await expect(studioBuilder.builderBlock()).rejects.toThrow(
            "No Beacon node is selected. Ask the user to select a node in Studio."
        );
    });

    it("reports a write the builder did not take", () => {
        const node = addStudioNode();
        // A share-link block: a compiled query and no draft until the builder seeds it.
        const seedBlock = queryBlocks.append({
            name: "Shared",
            draft: null,
            compiled: compileDraft(DRAFT),
            node: snapshotNode(node)
        });
        workspace.selectBlock(seedBlock.id);
        attach();

        expect(() => studioBuilder.writeDraft(seedBlock.id, makeEmptyDraft())).toThrow(
            "The builder is still loading the block. Call get_query again."
        );
        expect(workspace.activeBlock?.draft).toBeNull();
    });

    it("gives a ToolError when Studio cannot convert the query", async () => {
        expect(() => studioBuilder.querySql({} as never)).toThrow(
            new ToolError("Studio cannot convert this query to SQL.")
        );

        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, FILTERED);
        const spy = vi.spyOn(SQLQueryBuilder, "toSQL").mockImplementation(() => {
            throw new Error("bad filter");
        });
        try {
            await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
                new ToolError("Studio cannot convert this query to SQL.")
            );
        } finally {
            spy.mockRestore();
        }
    });
});

function live(): AbortSignal {
    return new AbortController().signal;
}

describe("studioHost.nodeByUrl", () => {
    it("matches a node URL with a default port", () => {
        for (const node of getNodes()) removeNode(node.id);
        addStudioNode();

        expect(studioHost.nodeByUrl("https://IHM.test:443/")).toEqual({
            name: "IHM",
            url: "https://ihm.test"
        });
        expect(studioHost.nodeByUrl("https://gone.test")).toBeNull();
    });
});

describe("studioHost.functions", () => {
    it("reads the functions of the node", async () => {
        for (const node of getNodes()) removeNode(node.id);
        addStudioNode();
        expect(await studioHost.functions({ name: "IHM", url: "https://ihm.test" })).toEqual([
            { name: "abs", node: "https://ihm.test" }
        ]);
    });
});

describe("studioHost.runSql", () => {
    const requireFilters = getSettings().requireQueryFilters;
    const NODE = { name: "IHM", url: "https://ihm.test" };

    beforeEach(() => {
        for (const node of getNodes()) removeNode(node.id);
        fake.requests.length = 0;
        fake.rows = [{ x: 1 }, { x: 2 }];
        fake.answer = null;
        fake.fields = null;
        setSetting("requireQueryFilters", true);
    });

    afterEach(() => {
        fake.rows = null;
        fake.fields = null;
        setSetting("requireQueryFilters", requireFilters);
    });

    it("runs SQL on the node through the guard", async () => {
        addStudioNode();

        const result = await studioHost.runSql(NODE, "SELECT x FROM t", live());

        expect(fake.requests.map((request) => [request.url, request.sql])).toEqual([
            ["https://ihm.test", "SELECT x FROM t"]
        ]);
        expect(result).toEqual({
            columns: ["x"],
            kinds: ["other"],
            rows: [{ x: 1 }, { x: 2 }],
            truncated: false
        });
    });

    it("gives the column kinds of a preview", async () => {
        addStudioNode();
        fake.rows = [{ d: 1329350400000, t: 1329350400000, s: "a" }];
        fake.fields = [
            { name: "d", type: new DateDay() },
            { name: "t", type: new TimestampMillisecond() },
            { name: "s", type: new Utf8() }
        ];

        const result = await studioHost.runSql(NODE, "SELECT d, t, s FROM t", live());

        expect(result.kinds).toEqual(["date", "timestamp", "other"]);
    });

    it("reads the value type of a dictionary column", async () => {
        addStudioNode();
        fake.rows = [{ d: 1329350400000, t: "a" }];
        fake.fields = [
            { name: "d", type: new Dictionary(new DateDay(), new Int32()) },
            { name: "t", type: new Dictionary(new Utf8(), new Int32()) }
        ];

        const result = await studioHost.runSql(NODE, "SELECT d, t FROM t", live());

        expect(result.kinds).toEqual(["date", "other"]);
    });

    it("refuses SQL that the guard refuses", async () => {
        addStudioNode();

        await expect(studioHost.runSql(NODE, "DROP TABLE t", live())).rejects.toThrow(
            "Studio refused the SQL:"
        );
        expect(fake.requests).toEqual([]);
    });

    it("stops on a user stop", async () => {
        addStudioNode();
        fake.answer = () => new Promise<never>(() => {});
        const controller = new AbortController();

        const pending = studioHost.runSql(NODE, "SELECT x FROM t", controller.signal);
        const checked = expect(pending).rejects.toThrow(new ToolError("The query stopped."));
        controller.abort();
        await checked;
    });

    it("refuses a node that left Studio", async () => {
        await expect(studioHost.runSql(NODE, "SELECT x FROM t", live())).rejects.toThrow(
            new ToolError("The node is no longer in Studio.")
        );
    });
});

describe("studioBuilder.countRows", () => {
    const requireFilters = getSettings().requireQueryFilters;

    beforeEach(() => {
        for (const node of getNodes()) removeNode(node.id);
        queryBlocks.clear();
        setActiveBlockId(null);
        workspace = new QueryWorkspace();
        fake.requests.length = 0;
        fake.count = 42n;
        fake.rows = null;
        fake.answer = null;
        setSetting("requireQueryFilters", true);
    });

    afterEach(() => {
        for (const clear of clears.splice(0)) clear();
        workspace.destroy();
        setSetting("requireQueryFilters", requireFilters);
        vi.useRealTimers();
    });

    async function filledBlock(draft: QueryDraft = FILTERED) {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, draft);
        return block;
    }

    it("builds the count SQL", async () => {
        const block = await filledBlock();
        const inner = SQLQueryBuilder.toSQL(workspace.activeBlock!.compiled!).replace(/;$/, "");

        const result = await studioBuilder.countRows(block.id, live());

        expect(fake.requests.map((request) => request.sql)).toEqual([
            `SELECT COUNT(*) AS count FROM (${inner}) AS q`
        ]);
        expect(result.count).toBe(42);
        expect(typeof result.count).toBe("number");
        expect(Number.isInteger(result.seconds * 10)).toBe(true);
    });

    it("sends the count on the node of the block", async () => {
        const current = addStudioNode();
        const other = addNode({ name: "Other", url: "https://other.test" });
        selectNode(current.id);
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        await workspace.setBlockNode(block.id, other);
        studioBuilder.writeDraft(block.id, FILTERED);

        await studioBuilder.countRows(block.id, live());

        expect(fake.requests.map((request) => request.url)).toEqual(["https://other.test"]);
    });

    it("stops the count on abort", async () => {
        const block = await filledBlock();
        const controller = new AbortController();
        controller.abort();

        await expect(studioBuilder.countRows(block.id, controller.signal)).rejects.toThrow(
            new ToolError("The count stopped.")
        );
    });

    it("stops the count after 30 seconds", async () => {
        const block = await filledBlock();
        vi.useFakeTimers();
        fake.answer = () => new Promise<never>(() => {});

        const pending = studioBuilder.countRows(block.id, live());
        const checked = expect(pending).rejects.toThrow(
            new ToolError("The count took longer than 30 seconds.")
        );
        await vi.advanceTimersByTimeAsync(30_000);
        await checked;
    });

    it("gives the guard reason for refused SQL", async () => {
        setSetting("requireQueryFilters", false);
        // A backslash before a quote reads in another way in some dialects.
        const block = await filledBlock({
            ...FILTERED,
            selectedFields: [{ name: "x\\", type: "Float64", selected_filters: [] }]
        });

        await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
            new ToolError("Studio refused the count SQL: workbench.sql.guard.backslashQuote.")
        );

        const spy = vi
            .spyOn(SQLQueryBuilder, "toSQL")
            .mockReturnValue('SELECT "x" FROM "t" WHERE DROP = 1;');
        try {
            await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
                new ToolError(
                    'Studio refused the count SQL: workbench.sql.guard.writeWord {"word":"DROP"}.'
                )
            );
        } finally {
            spy.mockRestore();
        }
        expect(fake.requests).toEqual([]);
    });

    it("follows the requireQueryFilters setting", async () => {
        const block = await filledBlock({
            ...FILTERED,
            selectedFields: [{ name: "x", type: "Float64", selected_filters: [] }]
        });

        await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
            new ToolError("Studio refused the count SQL: workbench.sql.guard.noFilter.")
        );
        expect(fake.requests).toEqual([]);

        setSetting("requireQueryFilters", false);
        const result = await studioBuilder.countRows(block.id, live());
        expect(result.count).toBe(42);
        expect(fake.requests).toHaveLength(1);
    });

    it("gives the server message", async () => {
        const block = await filledBlock();
        fake.answer = async () => {
            throw new Error("Table t does not exist.");
        };

        await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
            new ToolError("Table t does not exist.")
        );
    });

    it("reads a count as a number or a numeric string", async () => {
        const block = await filledBlock();
        fake.count = 7;
        expect((await studioBuilder.countRows(block.id, live())).count).toBe(7);
        fake.count = "12";
        expect((await studioBuilder.countRows(block.id, live())).count).toBe(12);
        fake.count = "many";
        await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
            new ToolError("The node gave no count.")
        );
    });

    it("refuses a count after the active block changed", async () => {
        const block = await filledBlock();
        workspace.addBlock();

        await expect(studioBuilder.countRows(block.id, live())).rejects.toThrow(
            "The active block changed. Call get_query again."
        );
        expect(fake.requests).toEqual([]);
    });
});

describe("studioBuilder preview", () => {
    const requireFilters = getSettings().requireQueryFilters;

    beforeEach(() => {
        for (const node of getNodes()) removeNode(node.id);
        queryBlocks.clear();
        setActiveBlockId(null);
        workspace = new QueryWorkspace();
        fake.requests.length = 0;
        fake.rows = null;
        fake.answer = null;
        setSetting("requireQueryFilters", true);
    });

    afterEach(() => {
        for (const clear of clears.splice(0)) clear();
        workspace.destroy();
        setSetting("requireQueryFilters", requireFilters);
        vi.useRealTimers();
    });

    function rowsOf(count: number) {
        return Array.from({ length: count }, (_, index) => ({ x: index }));
    }

    async function filledBlock() {
        addStudioNode();
        attach();
        const block = await studioBuilder.tableBlock(null, null);
        studioBuilder.writeDraft(block.id, FILTERED);
        return block;
    }

    async function sqlBlock(sql: string) {
        addStudioNode();
        attach();
        const block = studioBuilder.addSqlBlock(sql, null, null);
        return block;
    }

    it("previews a builder block with 100 rows", async () => {
        const block = await filledBlock();
        fake.rows = rowsOf(150);

        const result = await studioBuilder.preview(block.id, live());

        const { output, ...compiled } = JSON.parse(JSON.stringify(workspace.activeBlock!.compiled));
        expect(output).toBeDefined();
        expect(fake.requests[0].query).toEqual(compiled);
        expect(result.columns).toEqual(["x"]);
        expect(result.rows).toHaveLength(100);
        expect(result.truncated).toBe(true);
    });

    it("previews a SQL block through the guard", async () => {
        const block = await sqlBlock("SELECT x FROM t WHERE x > 1");
        fake.rows = rowsOf(150);

        const result = await studioBuilder.preview(block.id, live());

        expect(fake.requests.map((request) => request.sql)).toEqual([
            "SELECT x FROM t WHERE x > 1"
        ]);
        expect(result.rows).toHaveLength(100);
        expect(result.truncated).toBe(true);
    });

    it("gives all rows when fewer than the limit come back", async () => {
        const block = await filledBlock();
        fake.rows = rowsOf(3);

        const result = await studioBuilder.preview(block.id, live());

        expect(result.rows).toHaveLength(3);
        expect(result.truncated).toBe(false);
    });

    it("refuses a preview when the block is gone", async () => {
        const block = await filledBlock();
        workspace.addBlock();

        await expect(studioBuilder.preview(block.id, live())).rejects.toThrow(
            new ToolError("The active block changed. Call get_query again.")
        );
        await expect(studioBuilder.preview("gone", live())).rejects.toThrow(
            "The active block changed. Call get_query again."
        );
        expect(fake.requests).toEqual([]);
    });

    it("refuses a preview when Run became blocked", async () => {
        const block = await filledBlock();
        const reason = studioBuilder.runReason(block.id);
        expect(reason).toBeNull();
        studioBuilder.writeDraft(block.id, {
            ...FILTERED,
            selectedFields: [{ name: "x", type: "Float64", selected_filters: [] }]
        });
        expect(studioBuilder.runReason(block.id)).not.toBeNull();

        await expect(studioBuilder.preview(block.id, live())).rejects.toThrow(
            new ToolError(studioBuilder.runReason(block.id)!)
        );
        expect(fake.requests).toEqual([]);
    });

    it("stops a preview after 30 seconds", async () => {
        const block = await filledBlock();
        vi.useFakeTimers();
        fake.answer = () => new Promise<never>(() => {});

        const pending = studioBuilder.preview(block.id, live());
        const checked = expect(pending).rejects.toThrow(
            new ToolError("The preview took longer than 30 seconds.")
        );
        await vi.advanceTimersByTimeAsync(30_000);
        await checked;
    });

    it("stops a preview on a user stop", async () => {
        const block = await filledBlock();
        fake.answer = () => new Promise<never>(() => {});
        const controller = new AbortController();

        const pending = studioBuilder.preview(block.id, controller.signal);
        const checked = expect(pending).rejects.toThrow(new ToolError("The preview stopped."));
        controller.abort();
        await checked;
    });

    it("gives the run reason of a block", async () => {
        const block = await sqlBlock("SELECT x FROM t");

        const reason = studioBuilder.runReason(block.id);
        expect(reason).toEqual(expect.any(String));
        expect(reason).not.toBe("");

        setSetting("requireQueryFilters", false);
        expect(studioBuilder.runReason(block.id)).toBeNull();

        setSetting("requireQueryFilters", true);
        studioBuilder.writeSql(block.id, "SELECT x FROM t WHERE x > 1");
        expect(studioBuilder.runReason(block.id)).toBeNull();
    });
});
