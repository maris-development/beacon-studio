/**
 * QueryStore — a persistent, in-memory cache of query results (Apache Arrow
 * tables) that survives client-side navigation, so switching between visualizer
 * pages (map ↔ table ↔ chart) reuses the same result instead of re-executing the
 * query on every screen change.
 *
 * This module is a singleton: SvelteKit keeps modules alive across client-side
 * navigations, so the exported `queryStore` and its cache live for the whole page
 * session. The gzipped query on the URL (`?query=`) remains the durable identity
 * for deep-links/refresh; here it maps to a cache key.
 *
 * Two tiers: this in-memory LRU of decoded tables (RAM-bound, small), backed by an
 * OPFS cache of the raw compressed Arrow IPC bytes (`stores/opfs-arrow-cache.ts`)
 * that survives reloads and app restarts — a memory miss rehydrates locally
 * instead of re-executing the query. Heavy transforms (sort / min-max / coordinate
 * groups / geometry) are delegated to a shared worker.
 *
 * Every method that touches a node takes the {@link BeaconNode} as an
 * argument. The store reads no app-wide selection. A query record owns its node,
 * so two open queries can run on two nodes. The node URL is part of the
 * cache key, so results of two nodes never mix.
 *
 * The store runs one query at a time. See {@link QueryStore.ensure}.
 *
 * The store also runs the SQL text of a workbench SQL block (`{ sql }`). It runs as the
 * normal user, through the read-only guard of `sql/guard.ts`.
 */

import * as ApacheArrow from "apache-arrow";
import { getArrowDecoder, type QueryInput } from "@maris-development/beacon-client";
import { makeBeaconClient } from "@/beacon-api/client";
import type { BeaconNode, CompiledQuery, QueryWarning } from "@/beacon-api/types";
import { translate } from "@/i18n";
import { isSqlRunQuery, type RunQuery, type SqlRunQuery } from "@/query/run-query";
import { readOnlyResult } from "@/sql/guard";
import { opfsArrowCache } from "@/stores/opfs-arrow-cache";
import { recordExecution, type RecordExecutionInput } from "@/stores/query-history";
import { recordRunResult, resolveStoredQuery } from "@/stores/query-library";
import { getSettings } from "@/stores/settings";
import { snapshotNode } from "@/stores/stored-query";
import { addToast } from "@/stores/toasts";
import { describeQuery, track } from "@/telemetry";
import { getArrowWorker } from "@/workers/ArrowProcessingWorkerManager";
import type { SortDirection } from "@/util-types";
import { Utils } from "@/utils";

/**
 * Protective cap on result size (cells = rows × columns) to keep the browser
 * stable. The per-query `limit` is this divided by the number of selected
 * columns. The user sets the value on the settings page (`queryCellLimit`).
 *
 * Call this at the point of use. A read at module load would keep the value of
 * the first page load for ever.
 */
export function queryCellLimit(): number {
    return getSettings().queryCellLimit;
}

/** Max number of cached datasets kept in memory at once (`memoryCacheMaxEntries`). */
function maxEntries(): number {
    return getSettings().memoryCacheMaxEntries;
}

/** Max total cells across all cached datasets before oldest entries are evicted. */
function maxTotalCells(): number {
    return queryCellLimit() * 2;
}

/** Per-entry snapshot of the in-memory cache, for the cache-info UI. */
export interface MemoryCacheEntryInfo {
    key: string;
    /** Selected column names (alias preferred), for a compact summary. */
    columns: string[];
    rowCount: number;
    colCount: number;
    /** Estimated in-memory size of the decoded Arrow table, in bytes. */
    bytes: number;
    /** Whether this is the currently-displayed dataset. */
    isCurrent: boolean;
}

/** Aggregate + per-entry stats for the in-memory tier of the query cache. */
export interface MemoryCacheStats {
    entryCount: number;
    maxEntries: number;
    totalCells: number;
    maxTotalCells: number;
    totalBytes: number;
    /** Number of memoized derived tables (e.g. map display tables). */
    derivedTableCount: number;
    /** Most-recently-used first. */
    entries: MemoryCacheEntryInfo[];
}

/** A cached query result: the Arrow table plus its identifying query and metadata. */
export interface DatasetEntry {
    /** Stable cache key derived from the query (canonical JSON). */
    key: string;
    /** The query that produced this result (a clone; never mutated in place). */
    query: RunQuery;
    /** The decoded Arrow table. */
    table: ApacheArrow.Table;
    /** Number of rows in the result. */
    rowCount: number;
    /** Wall-clock fetch + decode duration in milliseconds. */
    duration: number;
    /** Server-assigned query id (from the `x-beacon-query-id` response header). */
    queryId: string | null;
    /** Non-fatal warnings raised during execution (e.g. `limit_reached`). */
    warnings: QueryWarning[];
    /** Where the result came from, and how the time was spent. For telemetry only. */
    stats?: RunStats;
}

/** The end of one {@link QueryStore.ensure} call: the result, or the reason it failed. */
export type RunOutcome = { entry: DatasetEntry } | { error: unknown };

/** Where one result came from, and how long each step took. */
export interface RunStats {
    /** `memory` and `opfs` are cache tiers. `network` is a run on the node. */
    tier: "memory" | "opfs" | "network";
    /** Time until the node answered with its headers. */
    serverMs?: number;
    /** Time to read the body. */
    transferMs?: number;
    /** Time to decode the Arrow stream. */
    decodeMs?: number;
    /** The size of the body, in bytes. */
    bytes?: number;
    /** The highest row count that the cell limit gave a SQL run. */
    rowLimit?: number;
}

class QueryStore {
    /**
     * The most recently ensured dataset. `$state.raw` so reassignment is reactive
     * but the Arrow table isn't deeply proxied (which would break its methods).
     */
    current = $state.raw<DatasetEntry | null>(null);
    /** True while at least one fetch is in flight. */
    isLoading = $state(false);

    /** Insertion-ordered LRU of cached datasets, keyed by `keyFor(query, node)`. */
    private cache = new Map<string, DatasetEntry>();
    /** In-flight fetches, so concurrent `ensure()` calls for the same key share one request. */
    private inFlight = new Map<string, Promise<DatasetEntry>>();
    /**
     * The run of now, and the control that stops it. The store runs one query at a
     * time, so a run of another query aborts this one first. See {@link ensure}.
     */
    private activeRun: { key: string; controller: AbortController } | null = null;
    /** Memoized map display tables (coordinate groups + geometry), keyed by dataset + lat/lon + decimals. */
    private mapTableCache = new Map<string, Promise<ApacheArrow.Table>>();
    /** The callers of {@link nextRun}, by stored query id. */
    private runWaiters = new Map<string, ((outcome: RunOutcome | null) => void)[]>();

    /**
     * When `false`, caching is bypassed end-to-end: `ensure()` never reads from or
     * writes to the in-memory or OPFS tiers, so every call re-executes the query.
     * Concurrent identical calls are still de-duped via {@link inFlight} while the
     * request is in flight. Toggled through the client facade.
     */
    private cacheEnabled = true;

    /** Whether the result cache (memory + OPFS) is currently active. */
    isCacheEnabled(): boolean {
        return this.cacheEnabled;
    }

    /**
     * Enables or disables the result cache. Disabling also drops everything already
     * cached (memory + OPFS), so a disabled cache can never serve a stale result.
     */
    setCacheEnabled(enabled: boolean): void {
        if (this.cacheEnabled === enabled) return;
        this.cacheEnabled = enabled;
        if (!enabled) this.invalidate();
    }

    /**
     * Computes a stable cache key for a query (object key order doesn't matter).
     * The URL of the node is part of the key: results persist across sessions
     * (OPFS tier), so the same query on another node must never share an entry.
     */
    keyFor(query: RunQuery, node: Pick<BeaconNode, "url"> | null): string {
        return stableStringify({ node: node?.url ?? null, query });
    }

    /** Returns a cached entry without fetching, or `undefined` if absent. */
    peek(query: RunQuery, node: Pick<BeaconNode, "url"> | null): DatasetEntry | undefined {
        return this.cache.get(this.keyFor(query, node));
    }

    /**
     * Return a cached entry for a cache key. Use it if you hold the `datasetKey`
     * of a {@link StoredQuery} and not the query. A deep-linked page can show a
     * cached result at once, and call `ensure()` after that.
     *
     * This method reads the memory tier only. A miss here can still be a hit in
     * the OPFS tier.
     */
    peekByKey(key: string | null | undefined): DatasetEntry | undefined {
        return key ? this.cache.get(key) : undefined;
    }

    /**
     * Returns the cached result for `query`: from memory, else rehydrated from the
     * OPFS tier, else fetched once (arrow-native, via `@maris-development/beacon-client`) from
     * `node`. On success the entry becomes {@link current}.
     *
     * The store runs one query at a time. Two calls for the same key share one
     * request. A call for another key aborts the request that runs, and the old
     * promise rejects with an `AbortError`. The last action of the user therefore
     * wins, and a slow node blocks no other query. A caller must test a rejection
     * with {@link isAbortError}, and must show no error for an abort.
     *
     * Does not throw on empty results — callers should check `entry.rowCount === 0`.
     *
     * `storedQueryId` is the id of the {@link StoredQuery} record that started this
     * run. It is the workbench block of the "Visualise" button, or the saved query
     * from a `?q=` link. Omit it if the query has no record. A share link and the
     * JSON editor have no record.
     *
     * The id is only bookkeeping. It does not change the cache, the request or the
     * result. It makes a link in two directions:
     *
     *   forward   The record gets the `datasetKey` of its result. Therefore a
     *             later visit shows the cached dataset with no new run.
     *   backward  The history entry gets the name and the builder state of the
     *             record. Therefore "open in workbench" restores the true draft.
     *             It does not build an approximate draft from the compiled query.
     *
     * Without the id, the app still runs the query, caches the result and adds a
     * history row. That row has no name and no draft. No record points to its
     * result.
     */
    ensure(query: RunQuery, node: BeaconNode, storedQueryId?: string): Promise<DatasetEntry> {
        const promise = this.ensureEntry(query, node, storedQueryId);
        if (storedQueryId !== undefined) {
            this.notifyRun(storedQueryId, promise);
        }
        return promise;
    }

    /**
     * Wait for the next {@link ensure} of a stored query, from any caller. Resolves
     * with `null` when `signal` aborts first.
     */
    nextRun(storedQueryId: string, signal: AbortSignal): Promise<RunOutcome | null> {
        return new Promise((resolve) => {
            if (signal.aborted) {
                resolve(null);
                return;
            }
            const waiter = (outcome: RunOutcome | null) => {
                signal.removeEventListener("abort", onAbort);
                resolve(outcome);
            };
            const onAbort = () => {
                const rest = (this.runWaiters.get(storedQueryId) ?? []).filter(
                    (other) => other !== waiter
                );
                if (rest.length === 0) this.runWaiters.delete(storedQueryId);
                else this.runWaiters.set(storedQueryId, rest);
                waiter(null);
            };
            this.runWaiters.set(storedQueryId, [
                ...(this.runWaiters.get(storedQueryId) ?? []),
                waiter
            ]);
            signal.addEventListener("abort", onAbort);
        });
    }

    private notifyRun(storedQueryId: string, promise: Promise<DatasetEntry>): void {
        const waiters = this.runWaiters.get(storedQueryId);
        if (!waiters) return;
        this.runWaiters.delete(storedQueryId);
        for (const waiter of waiters) {
            promise.then(
                (entry) => waiter({ entry }),
                (error: unknown) => waiter({ error })
            );
        }
    }

    private async ensureEntry(
        query: RunQuery,
        node: BeaconNode,
        storedQueryId?: string
    ): Promise<DatasetEntry> {
        const key = this.keyFor(query, node);

        if (this.cacheEnabled) {
            const cached = this.cache.get(key);
            if (cached) {
                this.touch(key, cached);

                // The cached entry holds the stats of its own run. This hit read no
                // node and no disk, so the copy that every caller sees says `memory`.
                const hit: DatasetEntry = { ...cached, stats: { ...cached.stats, tier: "memory" } };

                this.current = hit;
                this.recordHistory(hit, node, storedQueryId);
                return hit;
            }
        }

        const existing = this.inFlight.get(key);

        if (existing) return existing;

        // One query at a time. A run of another query stops this one.
        this.abortActiveRun();

        const controller = new AbortController();
        this.activeRun = { key, controller };
        this.isLoading = true;
        const startedAt = performance.now();

        const promise = this.load(query, key, node, controller.signal)
            .then((entry) => {
                if (this.cacheEnabled) this.insert(entry);
                this.current = entry;
                this.recordHistory(entry, node, storedQueryId);
                return entry;
            })
            .catch((error: unknown) => {
                // A cancel is a user action, not a fault. It gets its own event, so a
                // long run that a user gives up on stays visible.
                if (isAbortError(error)) {
                    track("query.cancel", {
                        level: "info",
                        nodeHost: node.url,
                        durationMs: performance.now() - startedAt,
                        props: { ...describeQuery(query) }
                    });
                } else {
                    track("query.error", {
                        nodeHost: node.url,
                        durationMs: performance.now() - startedAt,
                        message: error instanceof Error ? error.message : String(error),
                        props: { ...errorProps(error), ...describeQuery(query) }
                    });
                }

                throw error;
            })
            .finally(() => {
                this.inFlight.delete(key);
                if (this.activeRun?.controller === controller) this.activeRun = null;
                if (this.inFlight.size === 0) this.isLoading = false;
            });

        this.inFlight.set(key, promise);

        return promise;
    }

    /**
     * Stop the run of now, if there is one. The promise of that run rejects with
     * an `AbortError`. The `finally` of {@link ensure} then clears the state.
     */
    private abortActiveRun(): void {
        this.activeRun?.controller.abort();
        this.activeRun = null;
    }

    /**
     * Stop the query that runs. The user asked for it, or the page closed. The
     * caller of {@link ensure} sees an `AbortError`. See {@link isAbortError}.
     */
    cancel(): void {
        this.abortActiveRun();
    }

    /**
     * Removes a single cached query, or clears everything when called with no
     * argument. Pass the node of the query with `query`: the URL of the node is
     * part of the key, so a call without it matches no entry.
     */
    invalidate(query?: RunQuery, node?: Pick<BeaconNode, "url"> | null): void {
        if (!query) {
            this.cache.clear();
            this.mapTableCache.clear();
            this.current = null;
            void opfsArrowCache.clear();
            return;
        }
        const key = this.keyFor(query, node ?? null);
        this.cache.delete(key);
        this.purgeDerived(key);
        if (this.current?.key === key) this.current = null;
        void opfsArrowCache.remove(key);
    }

    /**
     * Add a dataset to the persisted query history. Also write the run stats to
     * the {@link StoredQuery} record that started the run. See
     * {@link QueryStore.ensure}.
     *
     * A failure here must never stop the execution of a query.
     */
    private recordHistory(
        entry: DatasetEntry,
        node: BeaconNode,
        storedQueryId: string | undefined
    ): void {
        track("query.execute", {
            nodeHost: node.url,
            queryId: entry.queryId,
            rowCount: entry.rowCount,
            durationMs: entry.duration,
            props: {
                ...entry.stats,
                ...describeQuery(entry.query)
            }
        });

        try {
            const origin = resolveStoredQuery(storedQueryId);
            recordExecution({
                datasetKey: entry.key,
                ...recordFieldsOf(entry.query),
                draft: origin?.draft ?? null,
                coordinateColumns: origin?.coordinateColumns ?? null,
                name: origin?.name,
                node: snapshotNode(node),
                rowCount: entry.rowCount,
                duration: entry.duration
            });
            recordRunResult(storedQueryId, {
                datasetKey: entry.key,
                rowCount: entry.rowCount,
                duration: entry.duration
            });
        } catch (error) {
            console.warn("Failed to record query history entry.", error);
        }
    }

    /**
     * Records a client-side download in the persisted query history. Downloads are
     * server-materialized — they bypass {@link ensure} and the result cache — so no
     * row count is available here; {@link recordExecution} preserves any existing
     * entry's count. Best-effort, mirroring {@link recordHistory}: never throws into
     * the caller.
     */
    recordDownload(
        query: CompiledQuery,
        node: BeaconNode,
        duration: number,
        storedQueryId?: string
    ): void {
        track("query.download", {
            nodeHost: node.url,
            durationMs: duration,
            props: {
                ...describeQuery(query),
                format: downloadFormat(query)
            }
        });

        try {
            const origin = resolveStoredQuery(storedQueryId);
            recordExecution({
                datasetKey: this.keyFor(query, node),
                compiled: query,
                draft: origin?.draft ?? null,
                coordinateColumns: origin?.coordinateColumns ?? null,
                name: origin?.name,
                node: snapshotNode(node),
                duration
            });
        } catch (error) {
            console.warn("Failed to record download in query history.", error);
        }
    }

    /**
     * Records a SQL preview or a SQL download in the persisted query history. Neither one runs
     * through {@link ensure}, so the result cache holds nothing. The key is the one of a full
     * run, so the history keeps one row for the SQL. Pass `rowCount` only when the run read
     * every row. Best-effort, like {@link recordDownload}.
     *
     * A download sends `query.download`, with the `format` of the file. A preview sends
     * `query.execute` with `preview: true`, so the dashboard keeps it apart from a viewer run.
     */
    recordSqlRun(
        sql: string,
        node: BeaconNode,
        run: {
            kind: "preview" | "download";
            duration: number;
            rowCount?: number;
            format?: string;
            storedQueryId?: string;
        }
    ): void {
        const query: SqlRunQuery = { sql: sql.trim() };

        if (run.kind === "download") {
            track("query.download", {
                nodeHost: node.url,
                durationMs: run.duration,
                props: { ...describeQuery(query), format: run.format ?? null }
            });
        } else {
            track("query.execute", {
                nodeHost: node.url,
                rowCount: run.rowCount,
                durationMs: run.duration,
                props: { ...describeQuery(query), preview: true }
            });
        }

        try {
            const origin = resolveStoredQuery(run.storedQueryId);
            recordExecution({
                datasetKey: this.keyFor(query, node),
                ...recordFieldsOf(query),
                draft: origin?.draft ?? null,
                coordinateColumns: origin?.coordinateColumns ?? null,
                name: origin?.name,
                node: snapshotNode(node),
                rowCount: run.rowCount,
                duration: run.duration
            });
        } catch (error) {
            console.warn("Failed to record SQL run in query history.", error);
        }
    }

    /** Snapshot of the in-memory cache for the cache-info UI (most-recent first). */
    stats(): MemoryCacheStats {
        const entries: MemoryCacheEntryInfo[] = [];
        let totalBytes = 0;
        for (const entry of this.cache.values()) {
            const bytes = tableByteLength(entry.table);
            totalBytes += bytes;
            entries.push({
                key: entry.key,
                columns: columnNamesOf(entry),
                rowCount: entry.rowCount,
                colCount: entry.table.numCols,
                bytes,
                isCurrent: this.current?.key === entry.key
            });
        }
        entries.reverse(); // cache is insertion-ordered (oldest first); show newest first.
        return {
            entryCount: this.cache.size,
            maxEntries: maxEntries(),
            totalCells: this.totalCells(),
            maxTotalCells: maxTotalCells(),
            totalBytes,
            derivedTableCount: this.mapTableCache.size,
            entries
        };
    }

    // -- transforms (delegated off-main-thread to the shared worker) -------------

    /** Sorts a cached dataset by a column, returning a new Arrow table. */
    sort(
        entry: DatasetEntry,
        column: string,
        direction: SortDirection
    ): Promise<ApacheArrow.Table> {
        return getArrowWorker().orderTableByColumn(entry.key, entry.table, column, direction);
    }

    /** Computes a column's numeric min/max for a cached dataset. */
    minMax(entry: DatasetEntry, column: string): Promise<{ min: number; max: number }> {
        return getArrowWorker().getColumnMinMax(entry.key, entry.table, column);
    }

    /** The unique values of a column of a cached dataset as text, sorted A to Z. Stops above `max` values. */
    textValues(
        entry: DatasetEntry,
        column: string,
        max: number
    ): Promise<{ values: string[]; truncated: boolean }> {
        return getArrowWorker().getColumnTextValues(entry.key, entry.table, column, max);
    }

    /** Counts the rows of a cached dataset inside a ring of [lon, lat] pairs. */
    countInRing(
        entry: DatasetEntry,
        ring: [number, number][],
        latitudeColumnName: string,
        longitudeColumnName: string
    ): Promise<number> {
        return getArrowWorker().countPointsInRing(
            entry.key,
            entry.table,
            ring,
            latitudeColumnName,
            longitudeColumnName
        );
    }

    /** Finds rows near a lat/lon in a cached dataset. */
    findSimilar(
        entry: DatasetEntry,
        latLon: [number, number],
        groupByDecimals?: number,
        latitudeColumnName?: string,
        longitudeColumnName?: string,
        maxRows?: number
    ): Promise<unknown[]> {
        return getArrowWorker().findSimilarRowsByLatLon(
            entry.key,
            entry.table,
            latLon,
            groupByDecimals,
            latitudeColumnName,
            longitudeColumnName,
            maxRows
        );
    }

    /**
     * Returns the map display table for a dataset: one row per rounded lat/lon, with
     * the first present value of each column, and a GeoArrow point geometry column
     * added. Memoized per dataset + lat/lon +
     * grouping precision, so revisiting the map viewer reuses it without recompute.
     */
    mapTable(
        entry: DatasetEntry,
        latitudeColumnName: string,
        longitudeColumnName: string,
        groupByDecimals: number = 3
    ): Promise<ApacheArrow.Table> {
        const memoKey = `${entry.key}|${latitudeColumnName}|${longitudeColumnName}|${groupByDecimals}`;
        const cached = this.mapTableCache.get(memoKey);
        if (cached) return cached;

        const promise = getArrowWorker().buildMapPointTable(
            entry.key,
            entry.table,
            latitudeColumnName,
            longitudeColumnName,
            groupByDecimals
        );
        this.mapTableCache.set(memoKey, promise);
        // A failed build must not stay cached, so a later call tries again.
        promise.catch(() => {
            if (this.mapTableCache.get(memoKey) === promise) this.mapTableCache.delete(memoKey);
        });
        return promise;
    }

    /** Loads a dataset: rehydrate from the OPFS tier if present, else fetch. */
    private async load(
        query: RunQuery,
        key: string,
        node: BeaconNode,
        signal: AbortSignal
    ): Promise<DatasetEntry> {
        if (this.cacheEnabled) {
            const restored = await this.restore(query, key);
            if (restored) return restored;
        }
        // The OPFS read can take a moment. A newer run can start in that time.
        signal.throwIfAborted();
        return this.fetch(query, key, node, signal);
    }

    /**
     * Rehydrates a dataset from the OPFS tier: decodes the persisted (zstd) Arrow IPC
     * bytes and rebuilds the entry from the sidecar metadata. Returns `undefined` on
     * any miss or decode failure (which falls through to a fetch).
     */
    private async restore(query: RunQuery, key: string): Promise<DatasetEntry | undefined> {
        const hit = await opfsArrowCache.get(key);
        if (!hit) return undefined;
        try {
            const start = performance.now();
            const decoder = await getArrowDecoder();
            const table = decoder.tableFromIPC(hit.bytes) as ApacheArrow.Table;
            return {
                key,
                query: Utils.cloneObject(query),
                table,
                rowCount: table.numRows,
                duration: hit.meta.duration,
                queryId: hit.meta.queryId,
                warnings: hit.meta.warnings,
                stats: {
                    tier: "opfs",
                    decodeMs: Math.round(performance.now() - start),
                    bytes: hit.bytes.byteLength
                }
            };
        } catch (error) {
            console.warn("Failed to decode OPFS-cached result; refetching.", error);
            void opfsArrowCache.remove(key);
            return undefined;
        }
    }

    /** Executes the query arrow-native on `node` and builds a {@link DatasetEntry}. */
    private async fetch(
        query: RunQuery,
        key: string,
        node: BeaconNode,
        signal: AbortSignal
    ): Promise<DatasetEntry> {
        if (isSqlRunQuery(query)) return this.fetchSql(query, key, node, signal);

        const client = makeBeaconClient(node);

        // Clone so we never mutate the caller's query, then apply the cell-limit guard.
        const payload = { ...Utils.cloneObject(query) } as Record<string, unknown>;
        const columnCount = Math.max(1, query.query_parameters?.length ?? 1);
        const cellLimit = queryCellLimit();
        const limit = Math.round(cellLimit / columnCount);
        payload.limit = limit;

        // Request the server's default (zstd) Arrow IPC stream by omitting `output`
        // entirely — any `output` here would be forwarded by @maris-development/beacon-client and could
        // yield a non-Arrow body. The local CompiledQuery shape is accepted server-side
        // via serde aliases (query_parameters→select, for_query_parameter→column, filters).
        delete payload.output;

        const start = performance.now();
        // `queryRaw` hands back the untouched Response, so we keep both the query-id
        // header and the raw bytes for the OPFS tier. Decoding then goes through the
        // SDK's own `getArrowDecoder`, which registers the zstd codec and the buffer
        // alignment patch, so we never re-implement zstd/IPC decoding here. The Table
        // is a real apache-arrow Table (arrow is deduped to one copy).
        const response = await client.queryRaw(payload as unknown as QueryInput, undefined, signal);

        // console.log('headers', [...response.headers.entries()]);

        const answered = performance.now();

        const queryId = response.headers.get("x-beacon-query-id") ?? Utils.randomUUID(); // generate a UUID if the server didn't provide one, or is blocked by CORS

        const bytes = new Uint8Array(await response.arrayBuffer());

        const transferred = performance.now();

        const decoder = await getArrowDecoder();

        const table = decoder.tableFromIPC(bytes) as ApacheArrow.Table;

        const decoded = performance.now();

        const rowCount = table.numRows;
        const warnings: QueryWarning[] = [];

        if (rowCount >= limit) {
            warnings.push("limit_reached");
            addToast({
                type: "warning",
                key: "query.toast.cellLimit",
                values: { cellLimit, rowCount }
            });
        }

        const duration = performance.now() - start;

        // Persist to OPFS in the background; never blocks returning the entry. We store
        // the table re-serialized as an uncompressed Arrow IPC stream, so the rehydrate
        // path is a plain `tableFromIPC` with no zstd dependency.
        // const ipcBytes = ApacheArrow.tableToIPC(table, 'stream');
        if (this.cacheEnabled) {
            void opfsArrowCache.put(key, bytes, { rowCount, duration, queryId, warnings });
        }

        return {
            key,
            query: Utils.cloneObject(query),
            table,
            rowCount,
            duration,
            queryId,
            warnings,
            stats: {
                tier: "network",
                serverMs: Math.round(answered - start),
                transferMs: Math.round(transferred - answered),
                decodeMs: Math.round(decoded - transferred),
                bytes: bytes.byteLength
            }
        };
    }

    /**
     * Runs the SQL of a workbench SQL block on `node`, as the normal user. The read
     * stops at the cell limit, because the column count is known only from the result.
     */
    private async fetchSql(
        query: SqlRunQuery,
        key: string,
        node: BeaconNode,
        signal: AbortSignal
    ): Promise<DatasetEntry> {
        const cellLimit = queryCellLimit();
        const start = performance.now();

        const result = await readOnlyResult(makeBeaconClient(node), query.sql, {
            signal,
            requireFilter: getSettings().requireQueryFilters,
            cellLimit
        });

        // The viewers check the SQL before they run it. This refusal is a safety net.
        if (result.kind === "refused") throw new Error(translate(result.reason));

        const { table, truncated, rowLimit } = result.value;
        const rowCount = table.numRows;
        const queryId = result.value.queryId ?? Utils.randomUUID();
        const warnings: QueryWarning[] = [];

        if (truncated) {
            warnings.push("limit_reached");
            addToast({
                type: "warning",
                key: "query.toast.cellLimit",
                values: { cellLimit, rowCount }
            });
        }

        const duration = performance.now() - start;

        if (this.cacheEnabled) {
            // A cut result keeps only its own rows. The bytes of the node hold more.
            const bytes = result.value.bytes ?? ApacheArrow.tableToIPC(table, "stream");
            void opfsArrowCache.put(key, bytes, { rowCount, duration, queryId, warnings });
        }

        return {
            key,
            query: Utils.cloneObject(query),
            table,
            rowCount,
            duration,
            queryId,
            warnings,
            stats: {
                tier: "network",
                serverMs: result.value.serverMs,
                transferMs: result.value.transferMs,
                bytes: result.value.byteLength,
                rowLimit
            }
        };
    }

    /** Marks a cached entry as most-recently-used. */
    private touch(key: string, entry: DatasetEntry): void {
        this.cache.delete(key);
        this.cache.set(key, entry);
    }

    /** Inserts an entry as most-recently-used and evicts down to the caps. */
    private insert(entry: DatasetEntry): void {
        this.cache.delete(entry.key);
        this.cache.set(entry.key, entry);
        this.evict();
    }

    /** Evicts least-recently-used entries until within the count and cell caps. */
    private evict(): void {
        while (this.cache.size > maxEntries()) {
            if (!this.deleteOldest()) break;
        }
        while (this.cache.size > 1 && this.totalCells() > maxTotalCells()) {
            if (!this.deleteOldest()) break;
        }
    }

    private deleteOldest(): boolean {
        const oldest = this.cache.keys().next().value as string | undefined;
        if (oldest === undefined) return false;
        this.cache.delete(oldest);
        this.purgeDerived(oldest);
        return true;
    }

    /** Drops memoized derived tables (e.g. map tables) belonging to a dataset key. */
    private purgeDerived(key: string): void {
        for (const memoKey of this.mapTableCache.keys()) {
            if (memoKey.startsWith(`${key}|`)) this.mapTableCache.delete(memoKey);
        }
    }

    private totalCells(): number {
        let cells = 0;
        for (const entry of this.cache.values()) {
            cells += entry.rowCount * Math.max(1, entry.table.numCols);
        }
        return cells;
    }
}

/**
 * True when a rejection is the abort of a superseded run. A caller must treat it
 * as a normal stop: no toast, no error state. See {@link QueryStore.ensure}.
 *
 * The test reads `name`, and not the class. `fetch` and `AbortSignal` both throw
 * a `DOMException` in a browser, but a polyfill can throw another error type.
 */
export function isAbortError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;

    return (error as { name?: unknown }).name === "AbortError";
}

/**
 * The class of one failure, for telemetry.
 *
 * A node answers a fault with a status code, and the client wraps that code in
 * its error. The status separates a bad query from a node that is down.
 */
function errorProps(error: unknown): Record<string, unknown> {
    if (!error || typeof error !== "object") return { errorKind: "unknown" };

    const raw = error as { name?: unknown; status?: unknown; response?: { status?: unknown } };
    const status = typeof raw.status === "number" ? raw.status : raw.response?.status;

    return {
        errorKind: typeof raw.name === "string" ? raw.name : "unknown",
        status: typeof status === "number" ? status : undefined
    };
}

/** The output format of a query, as one word for telemetry. */
function downloadFormat(query: CompiledQuery): string | null {
    const format = query.output?.format;

    if (typeof format === "string") return format;
    if (format) return "geoparquet";

    return null;
}

/** The query fields of a history record. A SQL record holds its text and no compiled query. */
function recordFieldsOf(query: RunQuery): Pick<RecordExecutionInput, "compiled" | "mode" | "sql"> {
    if (isSqlRunQuery(query)) return { compiled: null, mode: "sql", sql: query.sql };

    return { compiled: query, mode: "builder" };
}

/** The column names of a result, for the cache-info UI. SQL names its columns only in the result. */
function columnNamesOf(entry: DatasetEntry): string[] {
    if (isSqlRunQuery(entry.query)) return entry.table.schema.fields.map((field) => field.name);

    return (entry.query.query_parameters ?? []).map((p) => p.alias ?? p.column);
}

/** Estimated in-memory footprint of an Arrow table (sum of its batch buffers). */
function tableByteLength(table: ApacheArrow.Table): number {
    let bytes = 0;
    for (const batch of table.batches) bytes += batch.data.byteLength;
    return bytes;
}

/** Deterministic JSON: object keys sorted recursively, so equal queries share a key. */
function stableStringify(value: unknown): string {
    return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === "object") {
        const source = value as Record<string, unknown>;
        const sorted: Record<string, unknown> = {};
        for (const k of Object.keys(source).sort()) {
            sorted[k] = sortKeys(source[k]);
        }
        return sorted;
    }
    return value;
}

/** The app-wide persistent query-result cache. */
export const queryStore = new QueryStore();
