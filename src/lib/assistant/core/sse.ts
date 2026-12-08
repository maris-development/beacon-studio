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
