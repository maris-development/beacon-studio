import type { PageId } from "@/app-pages";
import type { CompiledQuery } from "@/beacon-api/types";
import type { MapCameraState } from "@/geo/map-camera";
import type { CoordinatePair } from "@/geo/spatial-selection";
import type { QueryDraft } from "@/query/draft";
import type { ChatTarget } from "./chat-target";

export interface HostNode {
    name: string;
    url: string;
}

export interface DatasetRow {
    path: string;
    format: string;
    size: number | null;
}

/** What the assistant tools need from Studio. Only `host/` implements it. */
export interface StudioHost {
    /** The default node: the node of the active query. */
    node(): HostNode | null;
    /** All nodes in Studio. */
    nodes(): HostNode[];
    /** The node that a URL names, by the URL rule of Studio. Null when no node matches. */
    nodeByUrl(url: string): HostNode | null;
    tables(node: HostNode): Promise<string[]>;
    tableSchema(node: HostNode, table: string): Promise<unknown>;
    functions(node: HostNode): Promise<unknown>;
    datasets(
        node: HostNode,
        options: { pattern: string | null; limit: number }
    ): Promise<DatasetRow[]>;
    /** Runs one read-only SQL statement on the node: 30 seconds at most. Throws `ToolError` on a refusal, a timeout or a stop. */
    runSql(node: HostNode, sql: string, signal: AbortSignal): Promise<PreviewRows>;
}

/** A result view of a query. Each is also a page id. */
export type ViewId = Exclude<PageId, "workbench">;

/** The run of a result page. `pending`: the run did not end in the wait time. */
export type ViewRun =
    | { status: "done"; rowCount: number; cellLimit: number | null }
    | { status: "failed"; error: string }
    | { status: "stopped" }
    | { status: "pending" };

export interface ChartColumns {
    x: string;
    y: string;
    color: string | null;
}

export type MapCamera = Pick<MapCameraState, "center" | "zoom">;

export interface BuilderBlock {
    id: string;
    name: string;
    mode: "builder" | "sql";
    draft: QueryDraft | null;
    coordinateColumns: CoordinatePair | null;
    compiled: CompiledQuery | null;
    node: HostNode | null;
    /** The text of a SQL block. Empty for a builder block. */
    sql: string;
}

/** What the builder tools need from the Data Explorer. Only `host/` implements it. */
export interface BuilderHost {
    page(): PageId | null;
    block(): BuilderBlock | null;
    /** The active builder block. Adds no block: throws on no block and on a SQL block. */
    builderBlock(): Promise<BuilderBlock>;
    /** The block for a new table: a new block for no block, a SQL block or another node. A new block gets the title. */
    tableBlock(node: HostNode | null, title: string | null): Promise<BuilderBlock>;
    /** Makes the block of a continued chat active, or adds one on its node and table. Throws `ToolError` with `NODE_GONE_ERROR` when the node is gone. */
    targetBlock(target: ChatTarget): Promise<BuilderBlock>;
    /** Picks the table of the active block as the user does, and returns the block after the write. */
    pickTable(blockId: string, table: string): BuilderBlock;
    writeDraft(blockId: string, draft: QueryDraft, pair?: CoordinatePair | null): void;
    querySql(compiled: CompiledQuery): string;
    /** Counts the rows of the active block on its node. */
    countRows(blockId: string, signal: AbortSignal): Promise<{ count: number; seconds: number }>;
    /** Writes the SQL of a block and returns the block as it is after the write. */
    writeSql(blockId: string, sql: string): BuilderBlock;
    /** Adds a SQL block on the node, selects it and returns it. A null node takes the node of the active block. */
    addSqlBlock(sql: string, node: HostNode | null, title: string | null): BuilderBlock;
    /** The user setting `requireQueryFilters`. */
    requireFilter(): boolean;
    /** The text that blocks Run for this block, with the user setting `requireQueryFilters`. Null when Run is free. */
    runReason(blockId: string): string | null;
    /** Runs a preview of the block on its node: 100 rows and 30 seconds at most. Throws `ToolError` on a timeout or a stop. */
    preview(blockId: string, signal: AbortSignal): Promise<PreviewRows>;
    /** Navigates to the view of the active block. */
    openView(page: PageId): Promise<void>;
    /** Navigates to a result view of the block, and waits for the run of that page. */
    showResult(view: ViewId, blockId: string, signal: AbortSignal): Promise<ViewRun>;
    /** Sets the plot columns on the chart page. Throws `ToolError` on another page or block. */
    setChart(blockId: string, columns: ChartColumns): void;
    /** Moves the map camera on the map page. Throws `ToolError` on another page or block. */
    setMapCamera(blockId: string, camera: MapCamera): void;
}

/** How the host reads a column: Arrow gives a date and a timestamp as epoch milliseconds. */
export type ValueFormat = "date" | "timestamp" | "other";

export interface PreviewRows {
    columns: string[];
    /** One entry per column, in the order of `columns`. */
    kinds: ValueFormat[];
    rows: Record<string, unknown>[];
    truncated: boolean;
}
