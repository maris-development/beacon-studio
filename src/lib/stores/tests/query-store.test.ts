import { beforeEach, describe, expect, it, vi } from "vitest";
import * as ApacheArrow from "apache-arrow";
import type { BeaconNode } from "@/beacon-api/types";
import { track } from "@/telemetry";
import { getArrowWorker } from "@/workers/ArrowProcessingWorkerManager";
import { queryStore, type DatasetEntry } from "../query-store.svelte";

vi.mock("@/telemetry", () => ({
    track: vi.fn(),
    describeQuery: vi.fn((query: { sql: string }) => ({ mode: "sql", sql: query.sql }))
}));
vi.mock("$app/paths", () => ({ resolve: (path: string) => path }));
vi.mock("@/stores/toasts", () => ({ addToast: vi.fn() }));
vi.mock("@/stores/query-history", () => ({ recordExecution: vi.fn() }));
vi.mock("@/stores/query-library", () => ({
    resolveStoredQuery: () => null,
    recordRunResult: vi.fn()
}));
vi.mock("@/beacon-api/client", () => ({ makeBeaconClient: vi.fn() }));
vi.mock("@/stores/opfs-arrow-cache", () => ({
    opfsArrowCache: { get: vi.fn(), put: vi.fn(), remove: vi.fn(), clear: vi.fn() }
}));
vi.mock("@/workers/ArrowProcessingWorkerManager", () => ({ getArrowWorker: vi.fn() }));

const NODE: BeaconNode = {
    id: "n1",
    name: "Node",
    url: "https://beacon.example.org",
    status: "online",
    latencyMs: 1,
    lastCheckedAt: null
};

describe("recordSqlRun telemetry", () => {
    beforeEach(() => {
        vi.mocked(track).mockClear();
    });

    it("sends a preview as query.execute with preview: true", () => {
        queryStore.recordSqlRun(" SELECT 1 ", NODE, { kind: "preview", duration: 12, rowCount: 1 });

        expect(track).toHaveBeenCalledTimes(1);
        expect(track).toHaveBeenCalledWith("query.execute", {
            nodeHost: NODE.url,
            rowCount: 1,
            durationMs: 12,
            props: { mode: "sql", sql: "SELECT 1", preview: true }
        });
    });

    it("sends a download as query.download with its format", () => {
        queryStore.recordSqlRun("SELECT 1", NODE, {
            kind: "download",
            duration: 30,
            format: "csv"
        });

        expect(track).toHaveBeenCalledTimes(1);
        expect(track).toHaveBeenCalledWith("query.download", {
            nodeHost: NODE.url,
            durationMs: 30,
            props: { mode: "sql", sql: "SELECT 1", format: "csv" }
        });
    });
});

describe("nextRun", () => {
    it("gives the error of the next run of the stored query", async () => {
        const wait = queryStore.nextRun("block-1", new AbortController().signal);
        const runs = queryStore.ensure({ sql: "DELETE FROM t" }, NODE, "block-1");
        await expect(runs).rejects.toThrow();
        const outcome = await wait;
        expect(outcome).not.toBeNull();
        expect(outcome && "error" in outcome).toBe(true);
    });

    it("gives null when the signal aborts first", async () => {
        const controller = new AbortController();
        const wait = queryStore.nextRun("block-2", controller.signal);
        controller.abort();
        expect(await wait).toBeNull();
    });
});

describe("mapTable", () => {
    const table = new ApacheArrow.Table({
        lat: ApacheArrow.vectorFromArray([1], new ApacheArrow.Float64()),
        lon: ApacheArrow.vectorFromArray([2], new ApacheArrow.Float64())
    });
    const entryOf = (key: string) => ({ key, table, rowCount: 1 }) as unknown as DatasetEntry;

    it("builds again after a failed build", async () => {
        const buildMapPointTable = vi
            .fn()
            .mockRejectedValueOnce(new Error("boom"))
            .mockResolvedValueOnce(table);
        vi.mocked(getArrowWorker).mockReturnValue({ buildMapPointTable } as never);
        const entry = entryOf("failed-once");

        await expect(queryStore.mapTable(entry, "lat", "lon", 3)).rejects.toThrow("boom");
        await expect(queryStore.mapTable(entry, "lat", "lon", 3)).resolves.toBe(table);
        expect(buildMapPointTable).toHaveBeenCalledTimes(2);
    });

    it("reuses a built table", async () => {
        const buildMapPointTable = vi.fn().mockResolvedValue(table);
        vi.mocked(getArrowWorker).mockReturnValue({ buildMapPointTable } as never);
        const entry = entryOf("built");

        await queryStore.mapTable(entry, "lat", "lon", 3);
        await queryStore.mapTable(entry, "lat", "lon", 3);
        expect(buildMapPointTable).toHaveBeenCalledTimes(1);
    });
});
