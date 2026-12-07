import { makeBeaconClient } from "@/beacon-api/client";
import { SQLQueryBuilder } from "@/beacon-api/query";
import type { BeaconNode, CompiledQuery } from "@/beacon-api/types";
import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
import { parseEntries } from "@/data-browser/datasets";
import type { QueryDraft } from "@/query/draft";
import { findByUrl, getCurrentNode } from "@/services/beacon-node";
import { readOnlyPreview } from "@/sql/guard";
import { getActivePage } from "@/stores/active-page.svelte";
import { getSettings } from "@/stores/settings";
import { hasNodeRef, queryModeOf, sqlTextOf } from "@/stores/stored-query";
import type { BuilderBlock, BuilderHost, HostNode, PageId, StudioHost } from "../core/host-api";
import { ToolError } from "../core/registry";
import { INCOMPLETE_ERROR } from "../core/tools/builder";
import { PAGE_ERROR } from "../core/tools/common";
import { guardReasonText } from "../core/tools/sql";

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

const COUNT_TIMEOUT_MS = 30_000;

function toSql(compiled: CompiledQuery): string {
    try {
        return SQLQueryBuilder.toSQL(compiled);
    } catch {
        throw new ToolError("Studio cannot convert this query to SQL.");
    }
}

function stoppedError(timedOut: boolean): ToolError {
    if (timedOut) {
        return new ToolError("The count took longer than 30 seconds.");
    }
    return new ToolError("The count stopped.");
}

interface CountSignal {
    signal: AbortSignal;
    timedOut(): boolean;
    done(): void;
}

// The stop signal of the user plus the time limit of a count.
function countSignal(stop: AbortSignal): CountSignal {
    if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
        const timeout = AbortSignal.timeout(COUNT_TIMEOUT_MS);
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
    }, COUNT_TIMEOUT_MS);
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

function attachedWorkspace(): QueryWorkspace | null {
    const active = getActivePage();
    if (active?.page === "workbench" && active.workspace instanceof QueryWorkspace) {
        return active.workspace;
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

export const studioBuilder: BuilderHost = {
    page() {
        return activePageId();
    },
    block() {
        const workspace = attachedWorkspace();
        if (!workspace) {
            return null;
        }
        return activeBuilderBlock(workspace);
    },
    async builderBlock() {
        const workspace = requireWorkspace();
        // list_tables read this node, so a new block must read it too.
        let stored = getCurrentNode();
        const previous = workspace.activeNode;
        if (previous) {
            stored = findByUrl(previous.url) ?? stored;
        }
        let block = workspace.activeBlock;
        if (!block || queryModeOf(block) === "sql") {
            block = workspace.addBlock();
        }
        if (!hasNodeRef(block.node)) {
            if (!stored) {
                throw new ToolError(
                    "No Beacon node is selected. Ask the user to select a node in Studio."
                );
            }
            // An empty draft asks nothing. A draft with columns can open a dialog.
            if (!(await workspace.setBlockNode(block.id, stored))) {
                throw new ToolError("The user kept the node of the block.");
            }
        }
        const result = activeBuilderBlock(requireWorkspace());
        if (!result || result.id !== block.id) {
            throw new ToolError("The active block changed. Call get_query again.");
        }
        return result;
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
    runReason() {
        throw new ToolError("Not available yet.");
    },
    async preview() {
        throw new ToolError("Not available yet.");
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
        const node = workspace.activeNode;
        if (!node) {
            throw new ToolError(
                "No Beacon node is selected. Ask the user to select a node in Studio."
            );
        }
        const stored = findByUrl(node.url);
        if (!stored) {
            throw new ToolError("The node is no longer in Studio.");
        }
        const sql = `SELECT COUNT(*) AS count FROM (${toSql(compiled).replace(/;\s*$/, "")}) AS q`;
        const limit = countSignal(signal);
        const started = performance.now();
        let rows: Record<string, unknown>[];
        try {
            const result = await readOnlyPreview(makeBeaconClient(stored), sql, {
                signal: limit.signal,
                requireFilter: getSettings().requireQueryFilters
            });
            if (result.kind === "refused") {
                throw new ToolError(
                    `Studio refused the count SQL: ${guardReasonText(result.reason)}.`
                );
            }
            if (result.value.cancelled) {
                throw stoppedError(limit.timedOut());
            }
            rows = result.value.rows;
        } catch (error) {
            if (error instanceof ToolError) {
                throw error;
            }
            if (limit.signal.aborted) {
                throw stoppedError(limit.timedOut());
            }
            if (error instanceof Error) {
                throw new ToolError(error.message);
            }
            throw new ToolError("The count failed.");
        } finally {
            limit.done();
        }
        const seconds = Math.round((performance.now() - started) / 100) / 10;
        return { count: countOf(rows[0]?.count), seconds };
    }
};

export const studioHost: StudioHost = {
    node() {
        const workspace = attachedWorkspace();
        if (workspace?.activeNode) {
            return toHostNode(workspace.activeNode);
        }
        return toHostNode(getCurrentNode());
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
    }
};
