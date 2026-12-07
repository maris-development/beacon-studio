import { describe, expect, it } from "vitest";
import { DEFAULT_PALETTE_ID } from "@/colors/palettes";
import {
    makeAxisConfig,
    makeChartViewState,
    makePlotConfig,
    usesXColumn,
    usesYColumn
} from "@/plots/plot-config";
import type { MapViewState } from "@/stores/stored-query";
import { chartWithColumns, mapWithCamera } from "../view-state";

const COLUMNS = { x: "time", y: "lat", color: "temp" };

describe("chartWithColumns", () => {
    it("sets the columns of the active plot", () => {
        const first = makePlotConfig({ id: "p1" });
        const second = makePlotConfig({ id: "p2", name: "Plot 2" });
        const stored = { plots: [first, second], activePlotId: "p2" };
        const next = chartWithColumns(stored, COLUMNS);
        expect(next.activePlotId).toBe("p2");
        expect(next.plots[0].x.column).toBeNull();
        expect(next.plots[1].x.column).toBe("time");
        expect(next.plots[1].y.column).toBe("lat");
        expect(next.plots[1].z?.column).toBe("temp");
    });

    it("starts one plot with no stored state", () => {
        const next = chartWithColumns(undefined, COLUMNS);
        expect(next.plots).toHaveLength(1);
        expect(next.plots[0].type).toBe("scatter");
        expect(next.plots[0].x.column).toBe("time");
        expect(next.activePlotId).toBe(next.plots[0].id);
    });

    it("resets an axis with a new column", () => {
        const plot = makePlotConfig({
            id: "p1",
            x: makeAxisConfig({ column: "time", min: 1, max: 5, label: "T" }),
            y: makeAxisConfig({ column: "old", min: 2, max: 3, label: "Y" })
        });
        const next = chartWithColumns(makeChartViewState([plot]), COLUMNS).plots[0];
        expect(next.x).toMatchObject({ column: "time", min: 1, max: 5, label: "T" });
        expect(next.y).toEqual(makeAxisConfig({ column: "lat" }));
    });

    it("clears the colour", () => {
        const plot = makePlotConfig({ id: "p1", z: makeAxisConfig({ column: "temp" }) });
        const next = chartWithColumns(makeChartViewState([plot]), { ...COLUMNS, color: null });
        expect(next.plots[0].z).toBeNull();
    });

    it("turns a plot without both axes into a scatter", () => {
        const plot = makePlotConfig({ id: "p1", type: "histogram" });
        const next = chartWithColumns(makeChartViewState([plot]), COLUMNS).plots[0];
        expect(next.type).toBe("scatter");
        expect(usesXColumn(next.type) && usesYColumn(next.type)).toBe(true);
    });
});

describe("mapWithCamera", () => {
    const camera = { center: [4, 52] as [number, number], zoom: 5 };

    it("keeps the other map state", () => {
        const stored: MapViewState = {
            dataColumn: "temp",
            colorScaleMin: 1,
            colorScaleMax: 9,
            palette: "viridis",
            paletteReverse: true,
            camera: { center: [0, 0], zoom: 1, bearing: 30, pitch: 20 }
        };
        expect(mapWithCamera(stored, camera)).toEqual({
            ...stored,
            camera: { center: [4, 52], zoom: 5, bearing: 30, pitch: 20 }
        });
    });

    it("keeps bearing and pitch of 0 without a stored camera", () => {
        const stored: MapViewState = {
            dataColumn: null,
            colorScaleMin: null,
            colorScaleMax: null,
            palette: "x",
            paletteReverse: false,
            camera: null
        };
        expect(mapWithCamera(stored, camera).camera).toEqual({
            center: [4, 52],
            zoom: 5,
            bearing: 0,
            pitch: 0
        });
    });

    it("starts a map state", () => {
        expect(mapWithCamera(undefined, camera)).toEqual({
            dataColumn: null,
            colorScaleMin: null,
            colorScaleMax: null,
            palette: DEFAULT_PALETTE_ID,
            paletteReverse: false,
            camera: { center: [4, 52], zoom: 5, bearing: 0, pitch: 0 }
        });
    });
});
