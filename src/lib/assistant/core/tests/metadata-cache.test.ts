import { describe, expect, it } from "vitest";
import type { HostNode, StudioHost } from "../host-api";
import { MetadataCache } from "../metadata-cache";

const A: HostNode = { name: "A", url: "https://a.test" };
const B: HostNode = { name: "B", url: "https://b.test" };

function schemaOf(comment: string) {
    return {
        fields: [{ name: "x", data_type: "Int32", nullable: true, metadata: { comment } }],
        metadata: {}
    };
}

function fakeHost() {
    const counts = { tables: 0, functions: 0, schema: 0, active: 0, maxActive: 0 };
    const failing = new Set<string>();
    const host: StudioHost = {
        node: () => A,
        nodes: () => [A],
        nodeByUrl: () => A,
        tables: async (node) => {
            counts.tables += 1;
            if (failing.has(`tables:${node.url}`)) {
                failing.delete(`tables:${node.url}`);
                throw new Error("down");
            }
            return [`${node.name}1`, `${node.name}2`];
        },
        tableSchema: async (_node, table) => {
            counts.schema += 1;
            counts.active += 1;
            counts.maxActive = Math.max(counts.maxActive, counts.active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            counts.active -= 1;
            if (failing.has(table)) {
                throw new Error("no schema");
            }
            return schemaOf(table);
        },
        datasets: async () => [],
        functions: async () => {
            counts.functions += 1;
            return [{ name: "abs" }];
        },
        runSql: async () => ({ columns: [], kinds: [], rows: [], truncated: false })
    };
    return { host, counts, failing };
}

describe("MetadataCache", () => {
    it("caches the function list per node", async () => {
        const { host, counts } = fakeHost();
        const cache = new MetadataCache(host);
        await cache.functions(A);
        expect(await cache.functions(A)).toEqual([{ name: "abs", params: [] }]);
        expect(counts.functions).toBe(1);
        await cache.functions(B);
        expect(counts.functions).toBe(2);
    });

    it("calls tables once per node", async () => {
        const { host, counts } = fakeHost();
        const cache = new MetadataCache(host);
        await Promise.all([cache.tables(A), cache.tables(A)]);
        expect(await cache.tables(A)).toEqual(["A1", "A2"]);
        expect(counts.tables).toBe(1);
    });

    it("keeps a cache per node URL", async () => {
        const { host, counts } = fakeHost();
        const cache = new MetadataCache(host);
        expect(await cache.tables(A)).toEqual(["A1", "A2"]);
        expect(await cache.tables(B)).toEqual(["B1", "B2"]);
        expect(counts.tables).toBe(2);
        const schemaA = await cache.schema(A, "t");
        const schemaB = await cache.schema(B, "t");
        expect(counts.schema).toBe(2);
        expect(schemaA).toEqual(schemaB);
    });

    it("retries after a failed call", async () => {
        const { host, counts, failing } = fakeHost();
        const cache = new MetadataCache(host);
        failing.add(`tables:${A.url}`);
        await expect(cache.tables(A)).rejects.toThrow("down");
        expect(await cache.tables(A)).toEqual(["A1", "A2"]);
        expect(counts.tables).toBe(2);
    });

    it("runs at most 4 schema calls at a time", async () => {
        const { host, counts } = fakeHost();
        const cache = new MetadataCache(host);
        const names = Array.from({ length: 10 }, (_, index) => `t${index}`);
        const result = await cache.schemas(A, names);
        expect(result.size).toBe(10);
        expect(counts.maxActive).toBe(4);
        expect(result.get("t3")?.columns[0].description).toBe("t3");
    });

    it("gives null for a failed schema in schemas", async () => {
        const { host, counts, failing } = fakeHost();
        const cache = new MetadataCache(host);
        failing.add("bad");
        const result = await cache.schemas(A, ["good", "bad"]);
        expect(result.get("bad")).toBeNull();
        expect(result.get("good")?.columns.length).toBe(1);
        failing.delete("bad");
        expect((await cache.schema(A, "bad")).columns.length).toBe(1);
        expect(counts.schema).toBe(3);
    });
});
