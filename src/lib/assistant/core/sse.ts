import type { ToolCall } from "./types";

/** Yield each `data:` payload of an SSE body. Stop at `[DONE]`, at the end, or on abort. */
export async function* readSseData(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal
): AsyncGenerator<string> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const onAbort = () => {
        void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", onAbort);
    try {
        while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (done) {
                buffer += decoder.decode();
                break;
            }
            buffer += decoder.decode(value, { stream: true });
            let newline = buffer.indexOf("\n");
            while (newline >= 0) {
                const line = buffer.slice(0, newline).replace(/\r$/, "");
                buffer = buffer.slice(newline + 1);
                const data = dataOf(line);
                if (data === "[DONE]") {
                    return;
                }
                if (data !== null) {
                    yield data;
                }
                newline = buffer.indexOf("\n");
            }
        }
        const last = dataOf(buffer.replace(/\r$/, ""));
        if (!signal.aborted && last !== null && last !== "[DONE]") {
            yield last;
        }
    } finally {
        signal.removeEventListener("abort", onAbort);
        void reader.cancel().catch(() => undefined);
    }
}

function dataOf(line: string): string | null {
    if (!line.startsWith("data:")) {
        return null;
    }
    const value = line.slice(5);
    if (value.startsWith(" ")) {
        return value.slice(1);
    }
    return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

/** Merge tool call deltas into the map. The key is the call index. */
export function mergeToolCallDeltas(acc: Map<number, ToolCall>, deltas: unknown[]): void {
    for (const delta of deltas) {
        if (!isRecord(delta)) {
            continue;
        }
        const index = typeof delta.index === "number" ? delta.index : 0;
        let call = acc.get(index);
        if (!call) {
            call = { id: "", name: "", arguments: "" };
            acc.set(index, call);
        }
        if (typeof delta.id === "string" && delta.id !== "") {
            call.id = delta.id;
        }
        const fn = delta.function;
        if (!isRecord(fn)) {
            continue;
        }
        if (typeof fn.name === "string") {
            call.name += fn.name;
        }
        if (typeof fn.arguments === "string") {
            call.arguments += fn.arguments;
        } else if (isRecord(fn.arguments)) {
            call.arguments += JSON.stringify(fn.arguments);
        }
    }
}
