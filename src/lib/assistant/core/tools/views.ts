import { isNumericDataType, isTemporalDataType } from "@/beacon-api/data-type";
import type { BuilderBlock, BuilderHost, ChartColumns, ViewId, ViewRun } from "../host-api";
import type { MetadataCache } from "../metadata-cache";
import { ToolError, type ToolEntry } from "../tool-contract";
import {
    INCOMPLETE_ERROR,
    NO_BLOCK_ERROR,
    NO_NODE_ERROR,
    NO_PAGE_ERROR,
    pageErrorView
} from "../tool-errors";
import { approvalBasis, matchName, strictObject } from "./tool-support";

const AXIS_ERROR =
    "The X and Y columns must hold numbers or times. Use a text column only as the colour.";
const UNCHECKED_NOTE =
    "The columns are not checked. The chart ignores a column that the result does not hold.";

const LON_MAX = 180;
const LAT_MAX = 85.0511;
const ZOOM_MAX = 22;

// The name of a selected column, exact or with one match in another case.
function selectedName(selected: string[], name: string): string {
    const found = matchName(selected, name);
    if (found === null) {
        throw new ToolError(
            `The query does not select "${name}". Selected columns: ${selected.join(", ")}.`
        );
    }
    return found;
}

async function checkedColumns(
    block: BuilderBlock,
    cache: MetadataCache,
    wanted: ChartColumns
): Promise<ChartColumns> {
    const draft = block.draft;
    if (!draft || draft.tableName === "" || draft.selectedFields.length === 0) {
        throw new ToolError(INCOMPLETE_ERROR);
    }
    if (!block.node) {
        throw new ToolError(NO_NODE_ERROR);
    }
    const selected = draft.selectedFields.map((field) => field.name);
    const columns: ChartColumns = {
        x: selectedName(selected, wanted.x),
        y: selectedName(selected, wanted.y),
        color: null
    };
    if (wanted.color !== null) {
        columns.color = selectedName(selected, wanted.color);
    }
    const schema = await cache.schema(block.node, draft.tableName);
    for (const name of [columns.x, columns.y]) {
        const info = schema.columns.find((column) => column.name === name);
        // A column that the schema lacks has no type to refuse.
        if (info && !isNumericDataType(info.dataType) && !isTemporalDataType(info.dataType)) {
            throw new ToolError(AXIS_ERROR);
        }
    }
    return columns;
}

// What the model gets from the run of the result page. A refused query is a tool error.
function runReport(run: ViewRun): Record<string, unknown> {
    if (run.status === "failed") {
        throw new ToolError(
            `The node refused the query: ${run.error} To fix the query, call show_view with the view query.`
        );
    }
    if (run.status === "stopped") {
        return { status: "stopped", note: "The run stopped before the end. You get no result." };
    }
    if (run.status === "pending") {
        return {
            status: "pending",
            note: "The query still runs on the page. You get no result status."
        };
    }
    if (run.cellLimit !== null) {
        return {
            status: "limit_reached",
            rowCount: run.rowCount,
            note: `The result reached the cell limit of ${run.cellLimit} cells, so the page shows only part of the rows. Make the result smaller with a filter, fewer columns or an aggregate. The user can also raise "Query cell limit" in the settings.`
        };
    }
    return {
        status: "done",
        rowCount: run.rowCount,
        note: "The page shows the result. You get no rows."
    };
}

function inRange(value: unknown, max: number, min = -max): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** The tools of the result views. The page decides which of them exist. */
export function viewTools(builder: BuilderHost, cache: MetadataCache): ToolEntry[] {
    const showView: ToolEntry = {
        name: "show_view",
        description:
            "Open the map, table or chart view of the active query. Studio runs the full query on that page, as the Run button does. You get the row count, a cell limit warning or the error of the node, but no rows. set_chart and set_map_view work only on their own page. The view query opens the Data Explorer, where you can change the query.",
        parameters: strictObject({
            view: { type: "string", enum: ["query", "map", "table", "chart"] }
        }),
        async run(args, ctx) {
            const page = builder.page();
            if (!page) {
                throw new ToolError(NO_PAGE_ERROR);
            }
            if (args.view === "query") {
                if (page !== "workbench") {
                    await builder.openView("workbench");
                }
                return {
                    view: "query",
                    opened: page !== "workbench",
                    note: "The Data Explorer is open. Change the query, then call show_view to show the result again."
                };
            }
            const view = args.view as ViewId;
            if (page === view) {
                return { view, opened: false, note: "The view is already open." };
            }
            const block = builder.block();
            if (!block) {
                throw new ToolError(NO_BLOCK_ERROR);
            }
            // The checks of the Run button: an incomplete query or a missing filter stops here.
            approvalBasis(builder, block);
            const run = await builder.showResult(view, block.id, ctx.signal);
            return { view, block: block.name, ...runReport(run) };
        }
    };
    const setChart: ToolEntry = {
        name: "set_chart",
        description:
            "Set the X, Y and colour column of the active plot in the chart view. Each column must be selected in the query. X and Y hold numbers or times. The colour can be text or null. You get no rows.",
        parameters: strictObject({
            x: { type: "string", minLength: 1 },
            y: { type: "string", minLength: 1 },
            color: { type: ["string", "null"] }
        }),
        async run(args) {
            if (builder.page() !== "chart") {
                throw new ToolError(pageErrorView("chart"));
            }
            const block = builder.block();
            if (!block) {
                throw new ToolError(NO_BLOCK_ERROR);
            }
            let color: string | null = null;
            if (typeof args.color === "string" && args.color !== "") {
                color = args.color;
            }
            const wanted = { x: String(args.x), y: String(args.y), color };
            // A block with no draft but a query has no selected columns to check.
            if (block.mode === "sql" || (!block.draft && block.compiled)) {
                builder.setChart(block.id, wanted);
                return { ...wanted, note: UNCHECKED_NOTE };
            }
            const columns = await checkedColumns(block, cache, wanted);
            builder.setChart(block.id, columns);
            return columns;
        }
    };

    const setMapView: ToolEntry = {
        name: "set_map_view",
        description:
            "Move the map camera of the map view. center is [longitude, latitude] in degrees. zoom is 0 to 22. The query stays as it is.",
        parameters: strictObject({
            center: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
            zoom: { type: "number" }
        }),
        async run(args) {
            if (builder.page() !== "map") {
                throw new ToolError(pageErrorView("map"));
            }
            const block = builder.block();
            if (!block) {
                throw new ToolError(NO_BLOCK_ERROR);
            }
            const [lon, lat] = args.center as number[];
            if (!inRange(lon, LON_MAX)) {
                throw new ToolError(`The longitude must be from -${LON_MAX} to ${LON_MAX}.`);
            }
            if (!inRange(lat, LAT_MAX)) {
                throw new ToolError(`The latitude must be from -${LAT_MAX} to ${LAT_MAX}.`);
            }
            if (!inRange(args.zoom, ZOOM_MAX, 0)) {
                throw new ToolError(`The zoom must be from 0 to ${ZOOM_MAX}.`);
            }
            const camera = { center: [lon, lat] as [number, number], zoom: args.zoom };
            builder.setMapCamera(block.id, camera);
            return camera;
        }
    };

    const tools = [showView];
    if (builder.page() === "chart") {
        tools.push(setChart);
    }
    if (builder.page() === "map") {
        tools.push(setMapView);
    }
    return tools;
}
