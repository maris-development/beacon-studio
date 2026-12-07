import { isNumericDataType, isTemporalDataType } from "@/beacon-api/data-type";
import type { BuilderBlock, BuilderHost, ViewId } from "../host-api";
import type { MetadataCache } from "../metadata-cache";
import { DENIED_ERROR, ToolError, type ApprovalRequest, type ToolEntry } from "../registry";
import { INCOMPLETE_ERROR, pageErrorView, strictObject } from "./common";

const CHANGED_ERROR = "The active block changed. Call get_query again.";

const AXIS_ERROR =
    "The X and Y columns must hold numbers or times. Use a text column only as the colour.";
const UNCHECKED_NOTE =
    "The columns are not checked. The chart ignores a column that the result does not hold.";

const LON_MAX = 180;
const LAT_MAX = 85.0511;
const ZOOM_MAX = 22;

// The name of a selected column, exact or with one match in another case.
function selectedName(selected: string[], name: string): string {
    let found = selected.find((item) => item === name);
    if (!found) {
        const lower = name.toLowerCase();
        const matches = selected.filter((item) => item.toLowerCase() === lower);
        if (matches.length === 1) {
            found = matches[0];
        }
    }
    if (!found) {
        throw new ToolError(
            `The query does not select "${name}". Selected columns: ${selected.join(", ")}.`
        );
    }
    return found;
}

interface ChartColumns {
    x: string;
    y: string;
    color: string | null;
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
        throw new ToolError("No Beacon node is selected. Ask the user to select a node in Studio.");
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

function inRange(value: unknown, max: number, min = -max): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** The tools of the result views. The page decides which of them exist. */
export function viewTools(builder: BuilderHost, cache: MetadataCache): ToolEntry[] {
    const showView: ToolEntry = {
        name: "show_view",
        description:
            "Open the map, table or chart view of the active query. The user must approve it, and Studio runs the full query on that page. You get no rows from it. set_chart and set_map_view work only on their own page.",
        parameters: strictObject({ view: { type: "string", enum: ["map", "table", "chart"] } }),
        readOnly: true,
        async run(args, ctx) {
            const view = args.view as ViewId;
            const page = builder.page();
            if (!page) {
                throw new ToolError("Open a Studio page first.");
            }
            if (page === view) {
                return { view, opened: false, note: "The view is already open." };
            }
            const block = builder.block();
            if (!block) {
                throw new ToolError("No query block is open.");
            }
            let statement = block.sql;
            let json: string | null = null;
            if (block.mode !== "sql") {
                if (!block.compiled) {
                    throw new ToolError(INCOMPLETE_ERROR);
                }
                statement = builder.querySql(block.compiled);
                json = JSON.stringify(block.compiled, null, 2);
            }
            const reason = builder.runReason(block.id);
            if (reason) {
                throw new ToolError(reason);
            }
            let node = "";
            if (block.node) {
                node = block.node.name;
            }
            const request: ApprovalRequest = {
                kind: "view",
                view,
                node,
                statements: [statement],
                json
            };
            if (!(await ctx.approve(request))) {
                throw new ToolError(DENIED_ERROR);
            }
            // The user can change the block while the card is open.
            const current = builder.block();
            if (!current || current.id !== block.id || builder.runReason(block.id) !== reason) {
                throw new ToolError(CHANGED_ERROR);
            }
            await builder.openView(view);
            return {
                view,
                opened: true,
                block: block.name,
                note: "Studio runs the query on that page. You get no rows from it."
            };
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
        readOnly: false,
        async run(args) {
            if (builder.page() !== "chart") {
                throw new ToolError(pageErrorView("chart"));
            }
            const block = builder.block();
            if (!block) {
                throw new ToolError("No query block is open.");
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
        readOnly: false,
        async run(args) {
            if (builder.page() !== "map") {
                throw new ToolError(pageErrorView("map"));
            }
            const block = builder.block();
            if (!block) {
                throw new ToolError("No query block is open.");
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
