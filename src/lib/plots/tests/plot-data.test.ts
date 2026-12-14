import { describe, expect, it } from "vitest";
import { makeAxisConfig, makePlotConfig } from "../plot-config";
import { fillEmptyAxes, isMapPlot } from "../plot-data";

describe("isMapPlot", () => {
    const names = ["decimalLatitude", "decimalLongitude", "temperature"];

    it("detects a map of the Darwin Core decimal pair", () => {
        const plot = makePlotConfig({
            x: makeAxisConfig({ column: "decimalLongitude" }),
            y: makeAxisConfig({ column: "decimalLatitude" })
        });

        expect(isMapPlot(plot, null, names)).toBe(true);
    });

    it("needs the longitude on X", () => {
        const plot = makePlotConfig({
            x: makeAxisConfig({ column: "decimalLatitude" }),
            y: makeAxisConfig({ column: "decimalLongitude" })
        });

        expect(isMapPlot(plot, null, names)).toBe(false);
    });
});

describe("fillEmptyAxes", () => {
    const names = ["year", "individualCount", "decimalLatitude", "decimalLongitude"];

    it("opens a scatter plot as a map", () => {
        const plot = fillEmptyAxes(makePlotConfig(), names, null);

        expect(plot.x.column).toBe("decimalLongitude");
        expect(plot.y.column).toBe("decimalLatitude");
    });

    it("takes the stored pair", () => {
        const pair = { latitude: "year", longitude: "individualCount" };
        const plot = fillEmptyAxes(makePlotConfig(), names, pair);

        expect(plot.x.column).toBe("individualCount");
        expect(plot.y.column).toBe("year");
    });

    it("takes the first columns without a pair", () => {
        const plot = fillEmptyAxes(makePlotConfig(), ["year", "individualCount"], null);

        expect(plot.x.column).toBe("year");
        expect(plot.y.column).toBe("individualCount");
    });

    it("takes the first columns for a line plot", () => {
        const plot = fillEmptyAxes(makePlotConfig({ type: "line" }), names, null);

        expect(plot.x.column).toBe("year");
        expect(plot.y.column).toBe("individualCount");
    });

    it("keeps an axis that the user set", () => {
        const plot = makePlotConfig({ x: makeAxisConfig({ column: "year" }) });
        const filled = fillEmptyAxes(plot, names, null);

        expect(filled.x.column).toBe("year");
        expect(filled.y.column).toBe("decimalLatitude");
    });

    it("returns the same plot when both axes are set", () => {
        const plot = makePlotConfig({
            x: makeAxisConfig({ column: "year" }),
            y: makeAxisConfig({ column: "individualCount" })
        });

        expect(fillEmptyAxes(plot, names, null)).toBe(plot);
    });
});
