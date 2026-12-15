import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import type { PageId } from "@/app-pages";
import { ApacheArrowUtils } from "@/arrow-utils";
import { SQLQueryBuilder } from "@/beacon-api/query";
import type { BeaconNode, CompiledQuery, NodeRef } from "@/beacon-api/types";
import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
import { parseEntries } from "@/data-browser/datasets";
import type { QueryDraft } from "@/query/draft";
import { findByUrl, getCurrentNode, getNodes, normalizeUrl } from "@/services/beacon-node";
import { translate } from "@/i18n";
import type { QueryInput } from "@maris-development/beacon-client";
import { DataType, Type } from "apache-arrow";
import { runPreview, type PreviewResult } from "@/sql/run";
import { getActivePage, type ActivePage } from "@/stores/active-page.svelte";
import { isAbortError, queryCellLimit, queryStore } from "@/stores/query-store.svelte";
import { getSettings } from "@/stores/settings";
import { hasNodeRef, queryModeOf, sqlTextOf, type StoredQuery } from "@/stores/stored-query";
import type {
    BuilderBlock,
    BuilderHost,
    HostNode,
    PreviewRows,
    StudioHost,
    ValueFormat
} from "../core/host-api";
import type { ChatTarget } from "../core/chat-target";
import { ToolError } from "../core/tool-contract";
import { PREVIEW_LIMIT } from "../core/summarise";
import {
    CHANGED_ERROR,
    INCOMPLETE_ERROR,
    NO_NODE_ERROR,
    NO_TABLE_ERROR,
    NODE_GONE_ERROR,
    PAGE_ERROR,
    pageErrorView,
    SQL_BLOCK_ERROR
} from "../core/tool-errors";
import { clientFor, guardedPreview, runTimed, stoppedError } from "./timed-request";
import { chartWithColumns, mapWithCamera } from "./view-state";

function toHostNode(node: BeaconNode | null): HostNode | null {
    if (!node) {
        return null;
    }
    return { name: node.name, url: node.url };
}

function hostNodes(nodes: BeaconNode[]): HostNode[] {
    return nodes.flatMap((node) => toHostNode(node) ?? []);
}

function toSql(compiled: CompiledQuery): string {
    try {
        return SQLQueryBuilder.toSQL(compiled);
    } catch {
        throw new ToolError("Studio cannot convert this query to SQL.");
    }
}

// The kind of a column from its Arrow type. A dictionary column counts as its value type.
function kindOf(type: unknown): ValueFormat {
    if (!(type instanceof DataType)) {
        return "other";
    }
    const valueType = ApacheArrowUtils.valueType(type);
    if (valueType.typeId === Type.Date) {
        return "date";
    }
    if (valueType.typeId === Type.Timestamp) {
        return "timestamp";
    }
    return "other";
}

function previewRowsOf(result: PreviewResult): PreviewRows {
    return {
        columns: result.columns,
        kinds: result.columns.map((_name, index) => kindOf(result.types[index])),
        rows: result.rows.slice(0, PREVIEW_LIMIT),
        truncated: result.truncated || result.rows.length > PREVIEW_LIMIT
    };
}

// Arrow gives an Int64 as a bigint. A node can also send a number or a numeric string.
function countOf(value: unknown): number {
    let count = Number.NaN;
    if (typeof value === "bigint") {
        count = Number(value);
    } else if (typeof value === "number") {
        count = value;
    } else if (typeof value === "string" && value.trim() !== "") {
        count = Number(value);
    }
    if (!Number.isFinite(count)) {
        throw new ToolError("The node gave no count.");
    }
    return count;
}

/** The page that shows now, or null. Reactive, because the active page store is. */
export function activePageId(): PageId | null {
    return getActivePage()?.page ?? null;
}

// The workspace of the page that shows now, on every page.
function pageWorkspace(): QueryWorkspace | null {
    const active = getActivePage();
    if (active && active.workspace instanceof QueryWorkspace) {
        return active.workspace;
    }
    return null;
}

// Only the workbench takes writes.
function attachedWorkspace(): QueryWorkspace | null {
    if (getActivePage()?.page === "workbench") {
        return pageWorkspace();
    }
    return null;
}

// A navigation can destroy the workspace between the page check of a tool and its write.
function requireWorkspace(): QueryWorkspace {
    const workspace = attachedWorkspace();
    if (!workspace) {
        throw new ToolError(PAGE_ERROR);
    }
    return workspace;
}

function activeBuilderBlock(workspace: QueryWorkspace): BuilderBlock | null {
    const block = workspace.activeBlock;
    if (!block) {
        return null;
    }
    let draft: QueryDraft | null = null;
    if (block.draft) {
        // The tools get plain data, not the reactive block.
        draft = JSON.parse(JSON.stringify(block.draft)) as QueryDraft;
    }
    let coordinateColumns = null;
    if (block.coordinateColumns) {
        coordinateColumns = { ...block.coordinateColumns };
    }
    let compiled: CompiledQuery | null = null;
    if (block.compiled) {
        compiled = JSON.parse(JSON.stringify(block.compiled)) as CompiledQuery;
    }
    return {
        id: block.id,
        name: block.name,
        mode: queryModeOf(block),
        draft,
        coordinateColumns,
        compiled,
        node: toHostNode(workspace.activeNode),
        sql: sqlTextOf(block)
    };
}

function activeBlockSnapshot(workspace: QueryWorkspace, blockId: string): BuilderBlock {
    const result = activeBuilderBlock(workspace);
    if (!result || result.id !== blockId) {
        throw new ToolError(CHANGED_ERROR);
    }
    return result;
}

// The approval card stays open, so the user can change the block meanwhile.
function activeBlockOrThrow(workspace: QueryWorkspace, blockId: string): StoredQuery {
    const block = workspace.activeBlock;
    if (!block || block.id !== blockId) {
        throw new ToolError(CHANGED_ERROR);
    }
    return block;
}

// The page must show the view, take a view write, and hold the block as its active block.
function viewTarget(
    view: "chart" | "map",
    blockId: string
): { workspace: QueryWorkspace; apply: NonNullable<ActivePage["applyView"]> } {
    const active = getActivePage();
    const workspace = pageWorkspace();
    if (!active || active.page !== view || !active.applyView || !workspace) {
        throw new ToolError(pageErrorView(view));
    }
    if (workspace.activeBlockId !== blockId) {
        throw new ToolError(pageErrorView(view));
    }
    return { workspace, apply: active.applyView };
}

// An empty draft asks nothing. A draft with columns can open a dialog.
async function assignBlockNode(
    workspace: QueryWorkspace,
    blockId: string,
    node: BeaconNode | null
): Promise<void> {
    if (!node) {
        throw new ToolError(NO_NODE_ERROR);
    }
    if (!(await workspace.setBlockNode(blockId, node))) {
        throw new ToolError("The user kept the node of the block.");
    }
}

// A block with no node takes the asked node, so it counts as the same node.
function isOtherNode(
    block: StoredQuery,
    current: BeaconNode | null,
    asked: HostNode | null
): boolean {
    const url = current?.url || block.node.url;
    if (!asked || !url) {
        return false;
    }
    return normalizeUrl(asked.url) !== normalizeUrl(url);
}

// The user can change the node, the mode or the table of the linked block meanwhile.
function matchesTarget(workspace: QueryWorkspace, block: StoredQuery, target: ChatTarget): boolean {
    const url = workspace.nodeFor(block)?.url;
    if (!url || normalizeUrl(url) !== normalizeUrl(target.node.url)) {
        return false;
    }
    if (queryModeOf(block) !== target.mode) {
        return false;
    }
    return target.mode === "sql" || block.draft?.tableName === target.table;
}

// A longer run still shows on the page. The model then gets the status "pending".
const RESULT_WAIT_MS = 120_000;

const VIEW_PATHS = {
    workbench: "/queries/workbench",
    map: "/visualisations/map-viewer",
    table: "/visualisations/table-explorer",
    chart: "/visualisations/chart-explorer"
} as const satisfies Record<PageId, string>;

export const studioBuilder: BuilderHost = {
    page() {
        return activePageId();
    },
    block() {
        const workspace = pageWorkspace();
        if (!workspace) {
            return null;
        }
        return activeBuilderBlock(workspace);
    },
    async builderBlock() {
        const workspace = requireWorkspace();
        const block = workspace.activeBlock;
        if (!block) {
            throw new ToolError(NO_TABLE_ERROR);
        }
        if (queryModeOf(block) === "sql") {
            throw new ToolError(SQL_BLOCK_ERROR);
        }
        if (!hasNodeRef(block.node)) {
            await assignBlockNode(workspace, block.id, getCurrentNode());
        }
        return activeBlockSnapshot(requireWorkspace(), block.id);
    },
    async tableBlock(node, title) {
        const workspace = requireWorkspace();
        let asked: BeaconNode | null = null;
        if (node) {
            asked = findByUrl(node.url);
            if (!asked) {
                throw new ToolError(NODE_GONE_ERROR);
            }
        }
        const previous = workspace.activeNode;
        let block = workspace.activeBlock;
        // The block of the user stays as it is.
        if (!block || queryModeOf(block) === "sql" || isOtherNode(block, previous, node)) {
            // list_tables read this node, so a new block must read it too.
            let blockNode = asked ?? getCurrentNode();
            if (!asked && previous) {
                blockNode = findByUrl(previous.url) ?? blockNode;
            }
            // Check before addBlock, so a refusal leaves no empty block.
            if (!blockNode) {
                throw new ToolError(NO_NODE_ERROR);
            }
            block = workspace.addBlock(title ?? undefined);
            await assignBlockNode(workspace, block.id, blockNode);
        } else if (!hasNodeRef(block.node)) {
            await assignBlockNode(workspace, block.id, asked ?? getCurrentNode());
        }
        return activeBlockSnapshot(requireWorkspace(), block.id);
    },
    async targetBlock(target) {
        const workspace = requireWorkspace();
        // Check before addBlock, so a refusal leaves no empty block.
        const node = findByUrl(target.node.url);
        if (!node) {
            throw new ToolError(NODE_GONE_ERROR);
        }
        const linked = workspace.blocks.find((block) => block.id === target.blockId);
        if (linked && matchesTarget(workspace, linked, target)) {
            workspace.selectBlock(linked.id);
            return activeBlockSnapshot(workspace, linked.id);
        }
        // The block of the user stays as it is.
        const block = workspace.addBlock();
        await assignBlockNode(workspace, block.id, node);
        if (target.mode === "sql") {
            await workspace.setActiveMode("sql");
        } else {
            workspace.pickActiveTable(target.table);
        }
        return activeBlockSnapshot(requireWorkspace(), block.id);
    },
    pickTable(blockId, table) {
        const workspace = requireWorkspace();
        const block = activeBlockOrThrow(workspace, blockId);
        if (queryModeOf(block) === "sql") {
            throw new ToolError(SQL_BLOCK_ERROR);
        }
        workspace.pickActiveTable(table);
        return activeBlockSnapshot(workspace, blockId);
    },
    writeDraft(blockId, draft, pair) {
        const workspace = requireWorkspace();
        activeBlockOrThrow(workspace, blockId);
        workspace.updateActiveDraft(draft, pair);
        // A block that waits for its seed drops a draft that does not compile.
        if (JSON.stringify(workspace.activeBlock?.draft) !== JSON.stringify(draft)) {
            throw new ToolError("The builder is still loading the block. Call get_query again.");
        }
    },
    querySql(compiled) {
        return toSql(compiled);
    },
    writeSql(blockId, sql) {
        const workspace = requireWorkspace();
        const block = activeBlockOrThrow(workspace, blockId);
        if (queryModeOf(block) !== "sql") {
            throw new ToolError("The block is not a SQL block. Call get_query again.");
        }
        workspace.updateBlockSql(blockId, sql);
        return activeBlockSnapshot(workspace, blockId);
    },
    addSqlBlock(sql, node, title) {
        const workspace = requireWorkspace();
        // No node ref gives the workspace default.
        let ref: NodeRef | null = workspace.activeBlock?.node ?? null;
        if (node) {
            ref = findByUrl(node.url);
            if (!ref) {
                throw new ToolError(NODE_GONE_ERROR);
            }
        }
        const added = workspace.addFromSql(sql, title ?? undefined, ref);
        return activeBlockSnapshot(workspace, added.id);
    },
    requireFilter() {
        return getSettings().requireQueryFilters;
    },
    runReason(blockId) {
        // A read, so every page with a workspace may call it.
        const workspace = pageWorkspace();
        if (!workspace) {
            throw new ToolError(PAGE_ERROR);
        }
        const block = activeBlockOrThrow(workspace, blockId);
        const reason = QueryWorkspace.blockReason(block, getSettings().requireQueryFilters);
        if (!reason) {
            return null;
        }
        return translate(reason.key, reason.values);
    },
    async preview(blockId, signal) {
        const workspace = requireWorkspace();
        const block = activeBlockOrThrow(workspace, blockId);
        const reason = studioBuilder.runReason(blockId);
        if (reason) {
            throw new ToolError(reason);
        }
        const sql = sqlTextOf(block);
        if (queryModeOf(block) === "sql") {
            return runTimed(workspace.activeNode, "preview", signal, async (client, limit) => {
                const requireFilter = getSettings().requireQueryFilters;
                const result = await guardedPreview(client, sql, limit, requireFilter, "preview");
                return previewRowsOf(result);
            });
        }
        const compiled = block.compiled;
        if (!compiled) {
            throw new ToolError(INCOMPLETE_ERROR);
        }
        return runTimed(workspace.activeNode, "preview", signal, async (client, limit) => {
            // The node takes the local query shape. No output field gives an Arrow stream.
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { output: _output, ...payload } = compiled;
            const result = await runPreview(client, payload as unknown as QueryInput, {
                signal: limit.signal,
                limit: PREVIEW_LIMIT
            });
            if (result.cancelled) {
                throw stoppedError(limit.timedOut(), "preview");
            }
            return previewRowsOf(result);
        });
    },
    async openView(view) {
        await goto(resolve(VIEW_PATHS[view]));
    },
    async showResult(view, blockId, signal) {
        const wait = AbortSignal.any([signal, AbortSignal.timeout(RESULT_WAIT_MS)]);
        // Listen before the navigation: the page can start its run during the goto.
        const run = queryStore.nextRun(blockId, wait);
        await goto(resolve(VIEW_PATHS[view]));
        const outcome = await run;
        if (outcome === null) {
            if (signal.aborted) {
                return { status: "stopped" };
            }
            return { status: "pending" };
        }
        if ("error" in outcome) {
            if (isAbortError(outcome.error)) {
                return { status: "stopped" };
            }
            return {
                status: "failed",
                error: String(
                    outcome.error instanceof Error ? outcome.error.message : outcome.error
                )
            };
        }
        const { entry } = outcome;
        let cellLimit: number | null = null;
        if (entry.warnings.includes("limit_reached")) {
            cellLimit = queryCellLimit();
        }
        return { status: "done", rowCount: entry.rowCount, cellLimit };
    },
    setChart(blockId, columns) {
        const { workspace, apply } = viewTarget("chart", blockId);
        apply(blockId, chartWithColumns(workspace.activeBlock?.view?.chart, columns));
    },
    setMapCamera(blockId, camera) {
        const { workspace, apply } = viewTarget("map", blockId);
        apply(blockId, mapWithCamera(workspace.activeBlock?.view?.map, camera));
    },
    async countRows(blockId, signal) {
        const workspace = requireWorkspace();
        const compiled = activeBlockOrThrow(workspace, blockId).compiled;
        if (!compiled) {
            throw new ToolError(INCOMPLETE_ERROR);
        }
        const sql = `SELECT COUNT(*) AS count FROM (${toSql(compiled).replace(/;\s*$/, "")}) AS q`;
        const started = performance.now();
        const rows = await runTimed(
            workspace.activeNode,
            "count",
            signal,
            async (client, limit) => {
                const result = await guardedPreview(
                    client,
                    sql,
                    limit,
                    getSettings().requireQueryFilters,
                    "count"
                );
                return result.rows;
            }
        );
        const seconds = Math.round((performance.now() - started) / 100) / 10;
        return { count: countOf(rows[0]?.count), seconds };
    }
};

export const studioHost: StudioHost = {
    node() {
        const active = pageWorkspace()?.activeNode;
        if (active) {
            return toHostNode(active);
        }
        return toHostNode(getCurrentNode());
    },
    nodes() {
        return hostNodes(getNodes());
    },
    nodeByUrl(url) {
        return toHostNode(findByUrl(url));
    },
    tables(node) {
        return clientFor(node).tables();
    },
    tableSchema(node, table) {
        return clientFor(node).tableSchema(table);
    },
    functions(node) {
        return clientFor(node).functions();
    },
    async datasets(node, options) {
        const query: { pattern?: string; limit: number } = { limit: options.limit };
        if (options.pattern) {
            query.pattern = options.pattern;
        }
        const raw = await clientFor(node).datasets(query);
        return parseEntries(raw).map((entry) => ({
            path: entry.path,
            format: entry.format,
            size: entry.size
        }));
    },
    runSql(node, sql, signal) {
        return runTimed(node, "query", signal, async (client, limit) => {
            // The statements of the assistant name a table and a column, so no filter is needed.
            const result = await guardedPreview(client, sql, limit, false, "query");
            return previewRowsOf(result);
        });
    }
};
