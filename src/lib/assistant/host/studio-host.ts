import { makeBeaconClient } from "@/beacon-api/client";
import { parseEntries } from "@/data-browser/datasets";
import { findByUrl, getCurrentNode } from "@/services/beacon-node";
import type { HostNode, StudioHost } from "../core/host-api";

// The stored node holds the token, so every request goes through it.
function clientFor(node: HostNode) {
    const stored = findByUrl(node.url);
    if (!stored) {
        throw new Error("The node is no longer in Studio.");
    }
    return makeBeaconClient(stored);
}

export const studioHost: StudioHost = {
    node() {
        const node = getCurrentNode();
        if (!node) {
            return null;
        }
        return { name: node.name, url: node.url };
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
