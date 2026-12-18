/**
 * StoredQuery is the record shape for every persisted query in the app.
 * Workbench blocks, saved queries and execution history all use it.
 *
 * The three types before this shared about 80% of their fields. They keep three
 * separate collections, because their identity and retention policies differ.
 * See `query-collection.ts`. Their shape is now the same. To move a record
 * between roles, copy it and set a new `role`.
 *
 * Every record holds both forms of the query:
 *   - `draft`    the editable builder state (table, columns, filters, output)
 *   - `compiled` the runnable CompiledQuery, always derived from the draft
 *
 * Saved and history records also hold the draft. Therefore "open in workbench"
 * restores the exact builder state. A record without a draft must rebuild an
 * approximate state from the compiled query.
 *
 * `datasetKey` links a record to its cached result. It is the `QueryStore` cache
 * key. The OPFS tier uses the same key. It is null before the first run.
 */

import type { BeaconNode, CompiledQuery, NodeRef } from "@/beacon-api/types";
import type { ChartViewState } from "@/plots/plot-config";
import type { QueryDraft } from "@/query/draft";
import { isSqlRunQuery, type RunQuery } from "@/query/run-query";
import { compileDraft } from "@/query/draft";
import { coordinateColumnsOf, type CoordinatePair } from "@/geo/spatial-selection";
import { describeQuery, track } from "@/telemetry";
import { Utils } from "@/utils";
import { resolve } from "$app/paths";
import { translate } from "@/i18n";

export type { NodeRef };

/** Which collection a record belongs to. */
export type StoredQueryRole = "block" | "saved" | "history";

/** How the user writes the query: with the builder, or as SQL text. */
export type QueryMode = "builder" | "sql";

/**
 * The camera of the map viewer. The values match the MapLibre camera options.
 * `center` is [longitude, latitude].
 */
export interface MapCameraState {
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
}

/**
 * The display state of the map viewer for one query: the column that the map
 * paints, the range of the legend and the camera.
 *
 * This is not part of the query. It never reaches the server, and it never
 * changes the cache key of a result. Therefore it lives beside `draft` and
 * `compiled`, and not inside them. A change to it must not drop the result of
 * the last run.
 */
export interface MapViewState {
    /** The column that the map paints. Null while the user picked none. */
    dataColumn: string | null;
    /** Null means "auto": the column's actual min/max. See `MapViewController`. */
    colorScaleMin: number | null;
    colorScaleMax: number | null;
    /**
     * The id of the colormap that paints the points. See `colors/palettes.ts`.
     * An unknown id falls back to the default, so an old record still draws.
     */
    palette: string;
    /** Turn the palette around. A depth column often needs this. */
    paletteReverse: boolean;
    camera: MapCameraState | null;
    /** True for the 3D globe. Missing in an old record, which reads as flat. */
    globe?: boolean;
    /** True when the globe turns by itself. Missing in an old record, which reads as false. */
    rotate?: boolean;
    /** The opacity of the points, from 0 to 1. Missing in an old record, which reads as 1. */
    opacity?: number;
    /** The size factor of the points. Missing in an old record, which reads as 1. */
    pointScale?: number;
    /** The stars and the Milky Way behind the globe. Missing in an old record, which reads as true, like the next two. */
    spaceStars?: boolean;
    /** The Sun and the Moon, with their markers. */
    spaceBodies?: boolean;
    /** The night side and the air over the globe. */
    daylight?: boolean;
    /** The sea floor source (`SeaFloorChoice`). Missing or unknown reads as the default. */
    seaFloor?: string;
    /** The opacity of the sea floor, from 0 to 1. Missing reads as the default. */
    seaFloorOpacity?: number;
}

/** The display state of each visualisation page for one query. */
export interface QueryViewState {
    map?: MapViewState;
    /** The plots of the chart explorer. See {@link ChartViewState}. */
    chart?: ChartViewState;
}

export interface StoredQuery {
    /** Stable identity. Internal deep-links put this id on the URL as `?q=`. */
    id: string;
    role: StoredQueryRole;
    /** The name the user sees ("Query 1", …). */
    name: string;
    /** Builder state. Null for a record from a share link or from the JSON editor. */
    draft: QueryDraft | null;
    /** The runnable query. Null while the draft is incomplete. */
    compiled: CompiledQuery | null;
    /**
     * The Beacon node that runs this query. It is the connection of the record,
     * not a label. Every run, download and cache key uses it. Resolve it with
     * `matchRef` or `resolveRef` in `@/services/beacon-node`.
     */
    node: NodeRef;
    /**
     * The columns that hold the position, or null to detect them. The map plots
     * this pair, and the area filter tests it. It is the only stored pair: the
     * area filter in `compiled` is derived from it.
     */
    coordinateColumns: CoordinatePair | null;
    /**
     * How the visualisation pages show this query. Null for a record that the
     * user never opened on the map. See {@link QueryViewState}.
     */
    view: QueryViewState | null;
    /** The {@link QueryStore} cache key of the last result. Null before the first run. */
    datasetKey: string | null;
    createdAt: number;
    updatedAt: number;
    /** Epoch ms of the most recent execution, or null if never run. */
    lastExecutedAt: number | null;
    executionCount: number;
    /** Row count of the most recent result. */
    rowCount: number | null;
    /** Duration (ms) of the most recent execution. */
    duration: number | null;
    /** Missing on a record from before SQL mode. Read it with {@link queryModeOf}. */
    mode?: QueryMode;
    /** The SQL text of SQL mode. Read it with {@link sqlTextOf}. */
    sql?: string;
}

/** The mode of a record. A record from before SQL mode is a builder record. */
export function queryModeOf(record: Pick<StoredQuery, "mode"> | null | undefined): QueryMode {
    if (record?.mode === "sql") return "sql";
    return "builder";
}

/** The SQL text of a record, or an empty string. */
export function sqlTextOf(record: Pick<StoredQuery, "sql"> | null | undefined): string {
    return record?.sql ?? "";
}

/**
 * The query that the query store runs for a record, or null when the record holds none.
 * A SQL record gives its trimmed text, so the cache key and the request hold the same text.
 */
export function runQueryOf(record: StoredQuery | null | undefined): RunQuery | null {
    if (queryModeOf(record) !== "sql") {
        return record?.compiled ?? compileDraft(record?.draft, record?.coordinateColumns ?? null);
    }

    const sql = sqlTextOf(record).trim();
    if (sql === "") return null;

    return { sql };
}

/** The fields a caller supplies; everything else is defaulted. */
export type StoredQueryInput = Partial<Omit<StoredQuery, "id" | "role">> & {
    role: StoredQueryRole;
};

/** Copies a config node down to the fields a record needs. Never the token. */
export function snapshotNode(node: BeaconNode | null | undefined): NodeRef {
    return {
        id: node?.id ?? "",
        name: node?.name ?? "",
        url: node?.url ?? ""
    };
}

/**
 * A ref for a node that the app knows by URL only. A share link gives this.
 * `matchRef` finds the node if the list holds that URL. If it does not, the
 * UI reads `url` and asks the user to add the node.
 */
export function nodeRefFromUrl(url: string): NodeRef {
    return { id: "", name: "", url: url.trim() };
}

/** True when a ref names a node at all. An empty ref names none. */
export function hasNodeRef(ref: NodeRef | null | undefined): boolean {
    return !!ref && (!!ref.id || !!ref.url);
}

/**
 * Build a record. This function adds the identity, the timestamps and empty run
 * stats. If the input has a `draft` but no `compiled`, it derives the compiled
 * form from the draft. Therefore callers do not sync the two forms manually.
 *
 * An input with no pair takes the pair of the area filter in `compiled`. A
 * later compile then tests the same columns.
 */
export function makeStoredQuery(input: StoredQueryInput): StoredQuery {
    const now = Date.now();
    let draft: QueryDraft | null = null;
    if (input.draft) {
        draft = Utils.cloneObject(input.draft);
    }

    let coordinateColumns: CoordinatePair | null = null;
    if (input.coordinateColumns) {
        coordinateColumns = { ...input.coordinateColumns };
    }

    let compiled: CompiledQuery | null;
    if (input.compiled) {
        compiled = Utils.cloneObject(input.compiled);
    } else {
        compiled = compileDraft(draft, coordinateColumns);
    }

    coordinateColumns ??= coordinateColumnsOf(compiled?.filters);

    return {
        id: Utils.createId("sq"),
        role: input.role,
        name: input.name ?? translate("query.untitled"),
        draft,
        compiled,
        node: input.node ?? snapshotNode(null),
        coordinateColumns,
        view: input.view ?? null,
        datasetKey: input.datasetKey ?? null,
        createdAt: input.createdAt ?? now,
        updatedAt: input.updatedAt ?? now,
        lastExecutedAt: input.lastExecutedAt ?? null,
        executionCount: input.executionCount ?? 0,
        rowCount: input.rowCount ?? null,
        duration: input.duration ?? null,
        mode: input.mode ?? "builder",
        sql: input.sql ?? ""
    };
}

/**
 * Copy a record under a new identity. "Save this block" and "duplicate" use this
 * function. The copy is independent of the source.
 *
 * The copy does not keep the run stats. The user never ran the copy, although
 * the app did run the query inside it.
 */
export function cloneStoredQuery(
    source: StoredQuery,
    overrides: Partial<StoredQuery> = {}
): StoredQuery {
    const now = Date.now();

    let draft: QueryDraft | null = null;
    if (source.draft) {
        draft = Utils.cloneObject(source.draft);
    }

    let compiled: CompiledQuery | null = null;
    if (source.compiled) {
        compiled = Utils.cloneObject(source.compiled);
    }

    // The copy keeps the view state of the source — the map and the plots — as
    // its own object. The user expects the same map and the same charts after
    // "duplicate" or "save this query".
    let view: QueryViewState | null = null;
    if (source.view) {
        view = Utils.cloneObject(source.view);
    }

    let coordinateColumns: CoordinatePair | null = null;
    if (source.coordinateColumns) {
        coordinateColumns = { ...source.coordinateColumns };
    }

    return {
        ...source,
        id: Utils.createId("sq"),
        draft,
        compiled,
        coordinateColumns,
        view,
        node: { ...source.node },
        datasetKey: null,
        createdAt: now,
        updatedAt: now,
        lastExecutedAt: null,
        executionCount: 0,
        rowCount: null,
        duration: null,
        ...overrides
    };
}

// -- share links -------------------------------------------------------------

/**
 * Internal navigation sends a record `id` as `?q=`. That id resolves only
 * against the storage of this browser. Therefore a share link must carry the
 * query itself, as a gzipped {@link SharedQuery} in `?query=`.
 *
 * Every share link opens the workbench. The workbench is the only page that
 * accepts a query without a record. From there the user can open any other page.
 */
export const SHARE_LINK_PATH = "/queries/workbench";

/**
 * The payload of `?query=`. It carries everything that the receiver needs, so
 * the link needs no second parameter.
 *
 * The payload never carries the token. The receiver supplies their own
 * credentials for a node that needs one.
 */
export type SharedQuery = {
    /**
     * The runnable query: a compiled builder query, or `{ sql }` for a SQL block. `{ sql }` is
     * the body of `POST /api/query`. Tell the two apart with `isSqlRunQuery`.
     */
    query: RunQuery;
    /** The name that the sender gave the query. */
    name: string;
    /** The node that runs the query. Empty when the sender named none. */
    nodeUrl: string;
    /**
     * The columns that hold the position. Optional: a link without it takes the
     * pair of the area filter in `query`, or detects one.
     */
    coordinateColumns?: CoordinatePair | null;
};

/**
 * The payload as it can arrive. A link of an older app version carries the node
 * URL under `instanceUrl`. {@link decodeSharedQuery} reads both spellings, so a
 * link that is already in the wild keeps its node.
 *
 * `instanceUrl` is a wire format, not a term. Never rename it.
 */
type IncomingSharedQuery = Partial<SharedQuery> & { instanceUrl?: string };

/** Gzip a payload for `?query=`. */
export function encodeSharedQuery(shared: SharedQuery): string {
    return Utils.objectToGzipString(shared);
}

/**
 * The search parameter that carries the node of a link that holds a bare
 * `CompiledQuery`. It is a wire format, not a term. Never rename it.
 */
export const LEGACY_NODE_PARAM = "instance";

/**
 * Read a `?query=` payload. The function throws for an input that holds no
 * query. The caller shows that message to the user.
 *
 * An old link holds a bare `CompiledQuery`, sometimes as a JSON string. Its node
 * is in the search parameter {@link LEGACY_NODE_PARAM}: pass that value as
 * `legacyNodeUrl`.
 */
export function decodeSharedQuery(value: string, legacyNodeUrl?: string | null): SharedQuery {
    let raw = Utils.gzipStringToObject<unknown>(value);
    if (typeof raw === "string") raw = JSON.parse(raw);

    if (!raw || typeof raw !== "object") {
        throw new Error("This link does not hold a shared query.");
    }

    let payload = raw as IncomingSharedQuery;
    const isBareQuery = "query_parameters" in raw;
    if (isBareQuery) {
        payload = { query: raw as CompiledQuery, nodeUrl: legacyNodeUrl ?? "" };
    }

    if (!payload.query || typeof payload.query !== "object") {
        throw new Error("This link does not hold a shared query.");
    }

    let query = payload.query;

    // Keep only the trimmed text, so the block and the cache key get the same SQL.
    if (isSqlRunQuery(query)) {
        const sql = query.sql.trim();
        if (sql === "") throw new Error("This link does not hold a shared query.");

        query = { sql };
    }

    const shared: SharedQuery = {
        query,
        name: payload.name ?? "",
        nodeUrl: payload.nodeUrl ?? payload.instanceUrl ?? "",
        coordinateColumns: readCoordinatePair(payload.coordinateColumns)
    };

    // The receiver of a link, not the sender. It counts the reach of a share.
    track("query.open", {
        nodeHost: shared.nodeUrl || undefined,
        props: {
            ...describeQuery(query),
            legacy: isBareQuery || payload.instanceUrl !== undefined
        }
    });

    return shared;
}

/** A pair from a link payload, or null when the value is no valid pair. */
function readCoordinatePair(value: unknown): CoordinatePair | null {
    const pair = value as Partial<CoordinatePair> | null | undefined;

    if (typeof pair?.latitude !== "string" || typeof pair?.longitude !== "string") {
        return null;
    }

    return { latitude: pair.latitude, longitude: pair.longitude };
}

/** The fields of a record that a share link carries. */
export type ShareableQuery = Pick<
    StoredQuery,
    "compiled" | "name" | "node" | "coordinateColumns" | "mode" | "sql"
>;

/**
 * Build an absolute share URL for a record. Returns null if the record has no
 * query, or if the app cannot encode it.
 *
 * The link carries the name and the URL of the node inside `?query=`. A query
 * runs on one node only, so the receiver needs that URL. It also carries the
 * coordinate pair, when the record stores one. It never carries a token.
 *
 * A SQL record sends `{ sql }` as its `query`.
 */
export function buildShareLink(record: ShareableQuery): string | null {
    let query: RunQuery | null = record.compiled;

    if (queryModeOf(record) === "sql") {
        const sql = sqlTextOf(record).trim();
        if (sql === "") return null;

        query = { sql };
    }

    if (!query) return null;

    const shared: SharedQuery = { query, name: record.name, nodeUrl: record.node?.url ?? "" };

    if (record.coordinateColumns) {
        shared.coordinateColumns = { ...record.coordinateColumns };
    }

    const gzipped = encodeSharedQuery(shared);

    if (!gzipped) return null;

    track("query.share", {
        nodeHost: record.node?.url,
        props: { ...describeQuery(query), linkChars: gzipped.length }
    });

    let origin = "http://localhost";
    if (typeof window !== "undefined") {
        origin = window.location.origin;
    }

    const url = new URL(resolve(SHARE_LINK_PATH), origin);
    url.searchParams.set("query", gzipped);

    return url.toString();
}
