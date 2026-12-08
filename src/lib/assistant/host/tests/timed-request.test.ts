import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { timedSignal } from "../timed-request";

describe("timedSignal without AbortSignal.any", () => {
    const any = AbortSignal.any;

    beforeEach(() => {
        // An older browser has no AbortSignal.any.
        delete (AbortSignal as { any?: unknown }).any;
    });

    afterEach(() => {
        AbortSignal.any = any;
        vi.useRealTimers();
    });

    it("aborts on a user stop", () => {
        expect(AbortSignal.any).toBeUndefined();
        const stop = new AbortController();
        const limit = timedSignal(stop.signal, 30_000);

        stop.abort();

        expect(limit.signal.aborted).toBe(true);
        expect(limit.timedOut()).toBe(false);
        limit.done();
    });

    it("aborts after the time limit", async () => {
        vi.useFakeTimers();
        const limit = timedSignal(new AbortController().signal, 30_000);

        await vi.advanceTimersByTimeAsync(30_000);

        expect(limit.signal.aborted).toBe(true);
        expect(limit.timedOut()).toBe(true);
    });

    it("clears the timer when the work is done", () => {
        vi.useFakeTimers();
        const limit = timedSignal(new AbortController().signal, 30_000);

        limit.done();

        expect(vi.getTimerCount()).toBe(0);
    });
});
