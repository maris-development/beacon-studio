// Mocked modules: none. jsdom gives the storage these stores use, and no test runs a query.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SQLQueryBuilder } from "@/beacon-api/query";
import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
import { compileDraft, makeEmptyDraft, type QueryDraft } from "@/query/draft";
import { addNode, getNodes, removeNode, selectNode } from "@/services/beacon-node";
import { setActivePage } from "@/stores/active-page.svelte";
import { queryBlocks, setActiveBlockId } from "@/stores/query-blocks";
import { snapshotNode } from "@/stores/stored-query";
import { ToolError } from "../../core/registry";
import { activePageId, studioBuilder, studioHost } from "../studio-host";

const PAGE_ERROR = "Open the Data Explorer (/queries/workbench) to change the query.";

const DRAFT: QueryDraft = {
    tableName: "t",
    selectedFields: [{ name: "x", type: "Float64", selected_filters: [] }],
    outputFormat: "csv"
};

let workspace: QueryWorkspace;
const clears: Array<() => void> = [];

function attach(page: "workbench" | "map" = "workbench") {
    clears.push(setActivePage({ page, workspace }));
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

    it("gives no block without the workbench", () => {
        workspace.addBlock();
        expect(studioBuilder.page()).toBeNull();
        expect(activePageId()).toBeNull();
        expect(studioBuilder.block()).toBeNull();

        attach("map");
        expect(studioBuilder.page()).toBe("map");
        expect(activePageId()).toBe("map");
        expect(studioBuilder.block()).toBeNull();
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
            node: { name: "IHM", url: "https://ihm.test" }
        });
        expect(studioHost.node()).toEqual({ name: "IHM", url: "https://ihm.test" });
    });

    it("adds a builder block next to a SQL block", async () => {
        addStudioNode();
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockMode(sqlBlock.id, "sql");
        workspace.updateBlockSql(sqlBlock.id, "SELECT 1");
        attach();

        const block = await studioBuilder.builderBlock();

        expect(block.id).not.toBe(sqlBlock.id);
        expect(block.mode).toBe("builder");
        expect(block.node).toEqual({ name: "IHM", url: "https://ihm.test" });
        expect(workspace.activeBlockId).toBe(block.id);
        expect(queryBlocks.find(sqlBlock.id)?.sql).toBe("SELECT 1");
    });

    it("writes the draft into the active block", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.builderBlock();

        studioBuilder.writeDraft(block.id, DRAFT);

        expect(workspace.activeBlock?.draft).toEqual(DRAFT);
        expect(workspace.activeBlock?.compiled).not.toBeNull();
    });

    it("gives the compiled query of the block", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.builderBlock();
        studioBuilder.writeDraft(block.id, DRAFT);

        const read = studioBuilder.block();
        expect(read?.compiled).not.toBeNull();
        expect(read?.compiled).toEqual(workspace.activeBlock?.compiled);
        expect(read?.compiled).not.toBe(workspace.activeBlock?.compiled);
    });

    it("converts the query like the SQL tab", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.builderBlock();
        studioBuilder.writeDraft(block.id, DRAFT);

        const compiled = workspace.activeBlock!.compiled!;
        expect(studioBuilder.querySql(compiled)).toBe(SQLQueryBuilder.toSQL(compiled));
    });

    it("refuses a write after the active block changed", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.builderBlock();
        workspace.addBlock();

        expect(() => studioBuilder.writeDraft(block.id, DRAFT)).toThrow(ToolError);
        expect(() => studioBuilder.writeDraft(block.id, DRAFT)).toThrow(
            "The active block changed. Call get_query again."
        );
    });

    it("gives the page error after the workbench detaches", async () => {
        addStudioNode();
        attach();
        const block = await studioBuilder.builderBlock();
        for (const clear of clears.splice(0)) clear();
        const count = queryBlocks.all().length;
        const draft = JSON.stringify(workspace.activeBlock?.draft);

        expect(() => studioBuilder.writeDraft(block.id, DRAFT)).toThrow(PAGE_ERROR);
        await expect(studioBuilder.builderBlock()).rejects.toThrow(PAGE_ERROR);
        expect(queryBlocks.all()).toHaveLength(count);
        expect(workspace.activeBlockId).toBe(block.id);
        expect(JSON.stringify(workspace.activeBlock?.draft)).toBe(draft);
    });

    it("keeps the node of the SQL block for a new builder block", async () => {
        const nodeA = addStudioNode();
        const nodeB = addNode({ name: "Other", url: "https://other.test" });
        const sqlBlock = workspace.addBlock();
        await workspace.setBlockNode(sqlBlock.id, nodeB);
        await workspace.setBlockMode(sqlBlock.id, "sql");
        selectNode(nodeA.id);
        attach();

        const block = await studioBuilder.builderBlock();

        expect(block.id).not.toBe(sqlBlock.id);
        expect(block.node).toEqual({ name: "Other", url: "https://other.test" });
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
});
