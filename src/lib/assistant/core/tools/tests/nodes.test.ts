import { describe, expect, it } from "vitest";
import type { HostNode } from "../../host-api";
import { ToolError } from "../../tool-contract";
import { nodeTools, pickNode } from "../nodes";
import { DEV, NODE as IHM, makeHost as sharedHost, run } from "./fixtures";

function makeHost(nodes: HostNode[] = [IHM, DEV]) {
    return sharedHost({ nodes: () => nodes });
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

    it("finds a node URL through host.nodeByUrl", () => {
        const host = sharedHost({
            nodeByUrl: (url) => {
                if (url === "https://IHM.test:443/") {
                    return IHM;
                }
                return null;
            }
        });
        expect(pickNode(host, "https://IHM.test:443/").name).toBe("IHM");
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
        const host = sharedHost({ node: () => null, nodes: () => [] });
        expect(messageOf(() => pickNode(host, null))).toContain("No Beacon node is selected");
    });
});

describe("list_nodes", () => {
    it("lists the nodes and the default", async () => {
        const outcome = await run(nodeTools(makeHost()), "list_nodes");
        expect(outcome.body).toEqual({
            default: "IHM",
            nodes: [
                { name: "IHM", url: "https://ihm.test" },
                { name: "DEV", url: "https://dev.test" }
            ]
        });
    });
});
