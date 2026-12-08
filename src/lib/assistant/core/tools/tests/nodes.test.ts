import { describe, expect, it } from "vitest";
import type { HostNode, StudioHost } from "../../host-api";
import { ToolError, runToolCall, type ToolContext } from "../../registry";
import { nodeTools, pickNode } from "../nodes";

const IHM: HostNode = { name: "IHM", url: "https://ihm.test" };
const DEV: HostNode = { name: "DEV", url: "https://dev.test" };

function makeHost(nodes: HostNode[] = [IHM, DEV]): StudioHost {
    return { node: () => IHM, nodes: () => nodes } as StudioHost;
}

function messageOf(work: () => unknown): string {
    try {
        work();
    } catch (error) {
        if (error instanceof ToolError) {
            return error.message;
        }
        throw error;
    }
    return "";
}

describe("pickNode", () => {
    it("uses the default node for null", () => {
        expect(pickNode(makeHost(), null).name).toBe("IHM");
    });

    it("matches a node name in another case", () => {
        expect(pickNode(makeHost(), "dev").url).toBe("https://dev.test");
    });

    it("matches a node URL in another form", () => {
        expect(pickNode(makeHost(), "HTTPS://DEV.test/").name).toBe("DEV");
    });

    it("lists the nodes for a removed node", () => {
        expect(messageOf(() => pickNode(makeHost(), "OLD"))).toBe(
            'Unknown node "OLD". Nodes: IHM (https://ihm.test), DEV (https://dev.test)'
        );
    });

    it("asks for the URL when two nodes share a name", () => {
        const host = makeHost([IHM, { name: "IHM", url: "https://other.test" }]);
        const message = messageOf(() => pickNode(host, "ihm"));
        expect(message).toContain("https://ihm.test");
        expect(message).toContain("https://other.test");
    });

    it("asks for a node when there is no default", () => {
        const host = { node: () => null, nodes: () => [] } as unknown as StudioHost;
        expect(messageOf(() => pickNode(host, null))).toContain("No Beacon node is selected");
    });
});

describe("list_nodes", () => {
    it("lists the nodes and the default", async () => {
        const ctx = {
            permissions: {},
            signal: new AbortController().signal,
            approve: async () => false
        } as unknown as ToolContext;
        const outcome = await runToolCall(
            nodeTools(makeHost()),
            { id: "c", name: "list_nodes", arguments: "{}" },
            ctx
        );
        expect(JSON.parse(outcome.content)).toEqual({
            default: "IHM",
            nodes: [
                { name: "IHM", url: "https://ihm.test" },
                { name: "DEV", url: "https://dev.test" }
            ]
        });
    });
});
