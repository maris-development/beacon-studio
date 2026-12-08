import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import type { PageId } from "@/app-pages";
import { makeBeaconClient } from "@/beacon-api/client";
import { SQLQueryBuilder } from "@/beacon-api/query";
import type { BeaconNode, CompiledQuery } from "@/beacon-api/types";
import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
import { parseEntries } from "@/data-browser/datasets";
import type { QueryDraft } from "@/query/draft";
import { findByUrl, getCurrentNode, getNodes, normalizeUrl } from "@/services/beacon-node";
import { translate } from "@/i18n";
import type { QueryInput } from "@maris-development/beacon-client";
import { DataType, Type } from "apache-arrow";
import { readOnlyPreview } from "@/sql/guard";
import { runPreview, type PreviewResult } from "@/sql/run";
import { getActivePage, type ActivePage } from "@/stores/active-page.svelte";
import { getSettings } from "@/stores/settings";
import { hasNodeRef, queryModeOf, sqlTextOf, type StoredQuery } from "@/stores/stored-query";
import type {
    BuilderBlock,
    BuilderHost,
    ColumnKind,
    HostNode,
    PreviewRows,
    StudioHost,
    ViewId
} from "../core/host-api";
import { ToolError } from "../core/tool-contract";
import { PREVIEW_LIMIT } from "../core/summarise";
import { INCOMPLETE_ERROR } from "../core/tools/builder";
import {
    NO_NODE_ERROR,
    NO_TABLE_ERROR,
    PAGE_ERROR,
    pageErrorView,
    SQL_BLOCK_ERROR
} from "../core/tools/common";
import { guardReasonText } from "../core/tools/sql";
import { chartWithColumns, mapWithCamera } from "./view-state";

function toHostNode(node: BeaconNode | null): HostNode | null {
    if (!node) {
        return null;
    }
    return { name: node.name, url: node.url };
}

// The stored node holds the token, so every request goes through it.
function clientFor(node: HostNode) {
    const stored = findByUrl(node.url);
    if (!stored) {
        throw new Error("The node is no longer in Studio.");
    }
    return makeBeaconClient(stored);
}

const TIMEOUT_MS = 30_000;

function toSql(compiled: CompiledQuery): string {
    try {
        return SQLQueryBuilder.toSQL(compiled);
    } catch {
        throw new ToolError("Studio cannot convert this query to SQL.");
    }
}

type Subject = "count" | "preview" | "query";

function stoppedError(timedOut: boolean, subject: Subject): ToolError {
    if (timedOut) {
        return new ToolError(`The ${subject} took longer than 30 seconds.`);
    }
    return new ToolError(`The ${subject} stopped.`);
}

interface TimedSignal {
    signal: AbortSignal;
    timedOut(): boolean;
    done(): void;
}

// The stop signal of the user plus a time limit.
function timedSignal(stop: AbortSignal, ms: number): TimedSignal {
    if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
        const timeout = AbortSignal.timeout(ms);
        return {
            signal: AbortSignal.any([stop, timeout]),
            timedOut: () => timeout.aborted,
            done: () => {}
        };
    }
    // Older browsers have no AbortSignal.any.
    const controller = new AbortController();
    let timedOut = false;
    const forward = () => controller.abort();
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, ms);
    if (stop.aborted) {
        controller.abort();
    } else {
        stop.addEventListener("abort", forward);
    }
    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        done: () => {
            clearTimeout(timer);
            stop.removeEventListener("abort", forward);
        }
    };
}

// One wrapper for every timed request: the node checks, the time limit and the error mapping.
async function runTimed<T>(
    node: HostNode | null,
    subject: Subject,
    stop: AbortSignal,
    work: (client: ReturnType<typeof makeBeaconClient>, limit: TimedSignal) => Promise<T>
): Promise<T> {
    if (!node) {
        throw new ToolError(NO_NODE_ERROR);
    }
    const stored = findByUrl(node.url);
    if (!stored) {
        throw new ToolError("The node is no longer in Studio.");
    }
    const limit = timedSignal(stop, TIMEOUT_MS);
    try {
        return await work(makeBeaconClient(stored), limit);
    } catch (error) {
        if (error instanceof ToolError) {
            throw error;
        }
        if (limit.signal.aborted) {
            throw stoppedError(limit.timedOut(), subject);
        }
        if (error instanceof Error) {
            throw new ToolError(error.message);
        }
        throw new ToolError(`The ${subject} failed.`);
    } finally {
        limit.done();
    }
}

// The kind of a column from its Arrow type. A dictionary column counts as its value type.
function kindOf(type: unknown): ColumnKind {
    if (!(type instanceof DataType)) {
        return "other";
    }
    let valueType: DataType = type;
    if (DataType.isDictionary(type)) {
        valueType = type.dictionary;
    }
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

function mappedActiveBlock(workspace: QueryWorkspace, blockId: string): BuilderBlock {
    const result = activeBuilderBlock(workspace);
    if (!result || result.id !== blockId) {
        throw new ToolError("The active block changed. Call get_query again.");
    }
    return result;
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
async function giveNode(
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

const VIEW_PATHS = {
    map: "/visualisations/map-viewer",
    table: "/visualisations/table-explorer",
    chart: "/visualisations/chart-explorer"
} as const satisfies Record<ViewId, string>;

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
            await giveNode(workspace, block.id, getCurrentNode());
        }
        return mappedActiveBlock(requireWorkspace(), block.id);
    },
    async tableBlock(node) {
        const workspace = requireWorkspace();
        let asked: BeaconNode | null = null;
        if (node) {
            asked = findByUrl(node.url);
            if (!asked) {
                throw new ToolError("The node is no longer in Studio.");
            }
        }
        const previous = workspace.activeNode;
        let block = workspace.activeBlock;
        // The block of the user stays as it is.
        if (!block || queryModeOf(block) === "sql" || isOtherNode(block, previous, node)) {
            // list_tables read this node, so a new block must read it too.
            let stored = asked ?? getCurrentNode();
            if (!asked && previous) {
                stored = findByUrl(previous.url) ?? stored;
            }
            // Check before addBlock, so a refusal leaves no empty block.
            if (!stored) {
                throw new ToolError(NO_NODE_ERROR);
            }
            block = workspace.addBlock();
            await giveNode(workspace, block.id, stored);
        } else if (!hasNodeRef(block.node)) {
            await giveNode(workspace, block.id, asked ?? getCurrentNode());
        }
        return mappedActiveBlock(requireWorkspace(), block.id);
    },
    pickTable(blockId, table) {
        const workspace = requireWorkspace();
        const block = workspace.activeBlock;
        if (!block || block.id !== blockId) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
        if (queryModeOf(block) === "sql") {
            throw new ToolError(SQL_BLOCK_ERROR);
        }
        workspace.pickActiveTable(table);
        return mappedActiveBlock(workspace, blockId);
    },
    writeDraft(blockId, draft, pair) {
        const workspace = requireWorkspace();
        if (workspace.activeBlockId !== blockId) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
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
        const block = workspace.activeBlock;
        if (!block || block.id !== blockId) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
        if (queryModeOf(block) !== "sql") {
            throw new ToolError("The block is not a SQL block. Call get_query again.");
        }
        workspace.updateBlockSql(blockId, sql);
        return mappedActiveBlock(workspace, blockId);
    },
    addSqlBlock(sql) {
        const workspace = requireWorkspace();
        // A SQL block with no node ref gets the workspace default.
        const node = workspace.activeBlock?.node;
        let added;
        if (hasNodeRef(node)) {
            added = workspace.addFromSql(sql, undefined, node);
        } else {
            added = workspace.addFromSql(sql);
        }
        return mappedActiveBlock(workspace, added.id);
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
        const block = workspace.activeBlock;
        if (!block || block.id !== blockId) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
        const reason = QueryWorkspace.blockReason(block, getSettings().requireQueryFilters);
        if (!reason) {
            return null;
        }
        return translate(reason.key, reason.values);
    },
    async preview(blockId, signal) {
        const workspace = requireWorkspace();
        const block = workspace.activeBlock;
        // The approval card stays open, so the user can change the block meanwhile.
        if (!block || block.id !== blockId) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
        const reason = studioBuilder.runReason(blockId);
        if (reason) {
            throw new ToolError(reason);
        }
        const compiled = block.compiled;
        const sql = sqlTextOf(block);
        const isSql = queryModeOf(block) === "sql";
        if (!isSql && !compiled) {
            throw new ToolError(INCOMPLETE_ERROR);
        }
        return runTimed(workspace.activeNode, "preview", signal, async (client, limit) => {
            let result: PreviewResult;
            if (isSql) {
                const guarded = await readOnlyPreview(client, sql, {
                    signal: limit.signal,
                    requireFilter: getSettings().requireQueryFilters
                });
                if (guarded.kind === "refused") {
                    throw new ToolError(
                        `Studio refused the SQL: ${guardReasonText(guarded.reason)}.`
                    );
                }
                result = guarded.value;
            } else {
                // The node takes the local query shape. No output field gives an Arrow stream.
                const payload = JSON.parse(JSON.stringify(compiled)) as Record<string, unknown>;
                delete payload.output;
                result = await runPreview(client, payload as unknown as QueryInput, {
                    signal: limit.signal,
                    limit: PREVIEW_LIMIT
                });
            }
            if (result.cancelled) {
                throw stoppedError(limit.timedOut(), "preview");
            }
            return previewRowsOf(result);
        });
    },
    async openView(view) {
        await goto(resolve(VIEW_PATHS[view]));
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
        if (workspace.activeBlockId !== blockId) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
        const compiled = workspace.activeBlock?.compiled;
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
                const result = await readOnlyPreview(client, sql, {
                    signal: limit.signal,
                    requireFilter: getSettings().requireQueryFilters
                });
                if (result.kind === "refused") {
                    throw new ToolError(
                        `Studio refused the count SQL: ${guardReasonText(result.reason)}.`
                    );
                }
                if (result.value.cancelled) {
                    throw stoppedError(limit.timedOut(), "count");
                }
                return result.value.rows;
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
        return getNodes().map((node) => ({ name: node.name, url: node.url }));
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
            const guarded = await readOnlyPreview(client, sql, {
                signal: limit.signal,
                requireFilter: false
            });
            if (guarded.kind === "refused") {
                throw new ToolError(`Studio refused the SQL: ${guardReasonText(guarded.reason)}.`);
            }
            const result = guarded.value;
            if (result.cancelled) {
                throw stoppedError(limit.timedOut(), "query");
            }
            return previewRowsOf(result);
        });
    }
};
