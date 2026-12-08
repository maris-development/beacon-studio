import { describe, expect, it } from "vitest";
import { readSseData } from "../sse";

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
