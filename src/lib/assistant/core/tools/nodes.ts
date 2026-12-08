import type { HostNode, StudioHost } from "../host-api";
import { ToolError, type ToolEntry } from "../tool-contract";
import { NO_NODE_ERROR } from "../tool-errors";
import type { JsonSchema } from "../validate";
import { strictObject } from "./tool-support";

export const NODE_PARAM: JsonSchema = {
    type: ["string", "null"],
    description: "A node name or URL from list_nodes. Null uses the node of the active query."
};

// Close to normalizeUrl of the services, which core cannot import.
function urlKey(url: string): string {
    return url.trim().toLowerCase().replace(/\/+$/, "");
}

function nodeList(nodes: HostNode[]): string {
    return nodes.map((node) => `${node.name} (${node.url})`).join(", ");
}

/** The node that a tool argument names. Null gives the default node. */
export function pickNode(host: StudioHost, value: unknown): HostNode {
    if (typeof value !== "string" || value.trim() === "") {
        const node = host.node();
        if (!node) {
            throw new ToolError(NO_NODE_ERROR);
        }
        return node;
    }
    const nodes = host.nodes();
    const key = urlKey(value);
    const byUrl = nodes.find((node) => urlKey(node.url) === key);
    if (byUrl) {
        return byUrl;
    }
    const name = value.trim().toLowerCase();
    const byName = nodes.filter((node) => node.name.trim().toLowerCase() === name);
    if (byName.length === 1) {
        return byName[0];
    }
    if (byName.length > 1) {
        throw new ToolError(
            `Two nodes are named "${value}". Give the URL: ${byName.map((node) => node.url).join(", ")}.`
        );
    }
    throw new ToolError(`Unknown node "${value}". Nodes: ${nodeList(nodes)}`);
}

/** The tool that lists the nodes of Studio. */
export function nodeTools(host: StudioHost): ToolEntry[] {
    const listNodes: ToolEntry = {
        name: "list_nodes",
        description:
            "List the Beacon nodes in Studio and the default node. Pass a node name or URL as node to another tool to read that node.",
        parameters: strictObject({}),
        async run() {
            return {
                default: host.node()?.name ?? null,
                nodes: host.nodes().map((node) => ({ name: node.name, url: node.url }))
            };
        }
    };
    return [listNodes];
}
