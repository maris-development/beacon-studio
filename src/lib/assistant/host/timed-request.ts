import { makeBeaconClient } from "@/beacon-api/client";
import { findByUrl } from "@/services/beacon-node";
import { readOnlyPreview } from "@/sql/guard";
import type { PreviewResult } from "@/sql/run";
import type { HostNode } from "../core/host-api";
import { ToolError } from "../core/tool-contract";
import { guardReasonText, NO_NODE_ERROR, NODE_GONE_ERROR } from "../core/tool-errors";

export type BeaconSdkClient = ReturnType<typeof makeBeaconClient>;

export type RequestKind = "count" | "preview" | "query";

const TIMEOUT_MS = 30_000;

// The stored node holds the token, so every request goes through it.
export function clientFor(node: HostNode): BeaconSdkClient {
    const stored = findByUrl(node.url);
    if (!stored) {
        throw new ToolError(NODE_GONE_ERROR);
    }
    return makeBeaconClient(stored);
}

export function stoppedError(timedOut: boolean, kind: RequestKind): ToolError {
    if (timedOut) {
        return new ToolError(`The ${kind} took longer than 30 seconds.`);
    }
    return new ToolError(`The ${kind} stopped.`);
}

export interface TimedSignal {
    signal: AbortSignal;
    timedOut(): boolean;
    done(): void;
}

// The stop signal of the user plus a time limit.
export function timedSignal(stop: AbortSignal, ms: number): TimedSignal {
    if (typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function") {
        const timeout = AbortSignal.timeout(ms);
        return {
            signal: AbortSignal.any([stop, timeout]),
            timedOut: () => timeout.aborted,
            done: () => {}
        };
    }
    // Older browsers have no AbortSignal.any.
    const controller = new AbortController();
    let timedOut = false;
    const forward = () => controller.abort();
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, ms);
    if (stop.aborted) {
        controller.abort();
    } else {
        stop.addEventListener("abort", forward);
    }
    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        done: () => {
            clearTimeout(timer);
            stop.removeEventListener("abort", forward);
        }
    };
}

// One wrapper for every timed request: the node checks, the time limit and the error mapping.
export async function runTimed<T>(
    node: HostNode | null,
    kind: RequestKind,
    stop: AbortSignal,
    work: (client: BeaconSdkClient, limit: TimedSignal) => Promise<T>
): Promise<T> {
    if (!node) {
        throw new ToolError(NO_NODE_ERROR);
    }
    const client = clientFor(node);
    const limit = timedSignal(stop, TIMEOUT_MS);
    try {
        return await work(client, limit);
    } catch (error) {
        if (error instanceof ToolError) {
            throw error;
        }
        if (limit.signal.aborted) {
            throw stoppedError(limit.timedOut(), kind);
        }
        if (error instanceof Error) {
            throw new ToolError(error.message);
        }
        throw new ToolError(`The ${kind} failed.`);
    } finally {
        limit.done();
    }
}

/** Runs read-only SQL through the guard. A refusal or a stop throws a `ToolError`. */
export async function guardedPreview(
    client: BeaconSdkClient,
    sql: string,
    limit: TimedSignal,
    requireFilter: boolean,
    kind: RequestKind
): Promise<PreviewResult> {
    const guarded = await readOnlyPreview(client, sql, { signal: limit.signal, requireFilter });
    if (guarded.kind === "refused") {
        let label = "SQL";
        if (kind === "count") {
            label = "count SQL";
        }
        throw new ToolError(`Studio refused the ${label}: ${guardReasonText(guarded.reason)}.`);
    }
    if (guarded.value.cancelled) {
        throw stoppedError(limit.timedOut(), kind);
    }
    return guarded.value;
}
