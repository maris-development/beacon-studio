import { describe, expect, it } from "vitest";
import { mergeToolCallDeltas, readSseData } from "../sse";
import type { ToolCall } from "../types";

function streamOf(...parts: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream({
        start(controller) {
            for (const part of parts) {
                controller.enqueue(encoder.encode(part));
            }
            controller.close();
        }
    });
}

async function collect(body: ReadableStream<Uint8Array>): Promise<string[]> {
    const out: string[] = [];
    for await (const data of readSseData(body, new AbortController().signal)) {
        out.push(data);
    }
    return out;
}

describe("readSseData", () => {
    it("yields data payloads and stops at DONE", async () => {
        const body = streamOf(
            'data: {"a":1}\n\n: comment\n\nevent: x\ndata: two\n\ndata: [DONE]\n\ndata: late\n\n'
        );
        expect(await collect(body)).toEqual(['{"a":1}', "two"]);
    });

    it("handles a payload split across two chunks", async () => {
        const body = streamOf('data: {"a"', ":1}\n\ndata: sec", "ond\n\n");
        expect(await collect(body)).toEqual(['{"a":1}', "second"]);
    });

    it("ends without DONE at end of stream", async () => {
        const body = streamOf("data: one\n\ndata: two\n");
        expect(await collect(body)).toEqual(["one", "two"]);
    });
});

describe("mergeToolCallDeltas", () => {
    it("merges tool call fragments by index", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [
            { index: 0, id: "c1", function: { name: "run", arguments: '{"a"' } }
        ]);
        mergeToolCallDeltas(acc, [{ index: 0, function: { arguments: ":1}" } }]);
        mergeToolCallDeltas(acc, [
            { index: 1, id: "c2", function: { name: "peek", arguments: "{}" } }
        ]);
        expect([...acc.values()]).toEqual([
            { id: "c1", name: "run", arguments: '{"a":1}' },
            { id: "c2", name: "peek", arguments: "{}" }
        ]);
    });

    it("accepts a whole tool call in one chunk", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [
            {
                index: 0,
                id: "c1",
                type: "function",
                function: { name: "run", arguments: { sql: "x" } }
            }
        ]);
        expect(acc.get(0)).toEqual({ id: "c1", name: "run", arguments: '{"sql":"x"}' });
    });

    it("starts a new call when a delta without index brings a new id", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [{ id: "c1", function: { name: "run", arguments: "{}" } }]);
        mergeToolCallDeltas(acc, [{ id: "c2", function: { name: "peek", arguments: "{}" } }]);
        mergeToolCallDeltas(acc, [{ function: { name: "third", arguments: "{}" } }]);
        expect([...acc.values()]).toEqual([
            { id: "c1", name: "run", arguments: "{}" },
            { id: "c2", name: "peek", arguments: "{}" },
            { id: "", name: "third", arguments: "{}" }
        ]);
    });

    it("treats a missing index as 0", () => {
        const acc = new Map<number, ToolCall>();
        mergeToolCallDeltas(acc, [{ function: { name: "run", arguments: "{" } }]);
        mergeToolCallDeltas(acc, [{ function: { arguments: "}" } }]);
        expect([...acc.keys()]).toEqual([0]);
        expect(acc.get(0)?.arguments).toBe("{}");
    });
});
