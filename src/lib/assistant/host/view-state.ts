import { DEFAULT_PALETTE_ID } from "@/colors/palettes";
import {
    makeAxisConfig,
    makeChartViewState,
    makePlotConfig,
    normaliseChartView,
    usesXColumn,
    usesYColumn,
    type ChartViewState,
    type PlotAxisConfig
} from "@/plots/plot-config";
import type { MapViewState } from "@/stores/stored-query";

export interface ChartColumns {
    x: string;
    y: string;
    color: string | null;
}

export interface MapCamera {
    center: [number, number];
    zoom: number;
}

// A new column resets the axis, so an old range and label never stay on it.
function axisFor(current: PlotAxisConfig | null, column: string): PlotAxisConfig {
    if (current && current.column === column) {
        return current;
    }
    return makeAxisConfig({ column });
}

/** The chart state with the columns on the active plot. The other plots stay. */
export function chartWithColumns(stored: unknown, columns: ChartColumns): ChartViewState {
    let state = normaliseChartView(stored);
    if (!state || state.plots.length === 0) {
        state = makeChartViewState([makePlotConfig()]);
    }
    const activeId = state.activePlotId ?? state.plots[0]?.id;
    const plots = state.plots.map((plot) => {
        if (plot.id !== activeId) {
            return plot;
        }
        let type = plot.type;
        if (!usesXColumn(type) || !usesYColumn(type)) {
            type = "scatter";
        }
        let z: PlotAxisConfig | null = null;
        if (columns.color !== null) {
            z = axisFor(plot.z, columns.color);
        }
        return {
            ...plot,
            type,
            x: axisFor(plot.x, columns.x),
            y: axisFor(plot.y, columns.y),
            z
        };
    });
    return { plots, activePlotId: activeId ?? null };
}

/** The map state with a new centre and zoom. Everything else stays. */
export function mapWithCamera(
    stored: MapViewState | null | undefined,
    camera: MapCamera
): MapViewState {
    const base: MapViewState = stored ?? {
        dataColumn: null,
        colorScaleMin: null,
        colorScaleMax: null,
        palette: DEFAULT_PALETTE_ID,
        paletteReverse: false,
        camera: null
    };
    return {
        ...base,
        camera: {
            center: [camera.center[0], camera.center[1]],
            zoom: camera.zoom,
            bearing: base.camera?.bearing ?? 0,
            pitch: base.camera?.pitch ?? 0
        }
    };
}
