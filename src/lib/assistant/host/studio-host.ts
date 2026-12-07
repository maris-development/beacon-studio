import { makeBeaconClient } from "@/beacon-api/client";
import { SQLQueryBuilder } from "@/beacon-api/query";
import type { BeaconNode, CompiledQuery } from "@/beacon-api/types";
import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
import { parseEntries } from "@/data-browser/datasets";
import type { QueryDraft } from "@/query/draft";
import { findByUrl, getCurrentNode } from "@/services/beacon-node";
import { getActivePage } from "@/stores/active-page.svelte";
import { hasNodeRef, queryModeOf } from "@/stores/stored-query";
import type { BuilderBlock, BuilderHost, HostNode, PageId, StudioHost } from "../core/host-api";
import { ToolError } from "../core/registry";

const PAGE_ERROR = "Open the Data Explorer (/queries/workbench) to change the query.";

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
        node: toHostNode(workspace.activeNode)
    };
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
        return SQLQueryBuilder.toSQL(compiled);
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
