import { describe, expect, it } from "vitest";
import {
    DEFAULT_SEA_FLOOR,
    DEFAULT_SEA_FLOOR_OPACITY,
    hillshadePaint,
    normaliseSeaFloor,
    normaliseSeaFloorOpacity,
    SEA_FLOOR_IDS,
    SEA_FLOOR_PREFIX,
    SEA_FLOOR_SOURCE,
    SEA_FLOOR_SOURCES,
    seaFloorLayers
} from "../bathymetry";

describe("seaFloorLayers", () => {
    it("draws depth colours and shading for the terrain tiles", () => {
        const layers = seaFloorLayers("terrain", 0.5);
        expect(layers.map((layer) => layer.type)).toEqual(["color-relief", "hillshade"]);
        expect(
            layers.every((layer) => "source" in layer && layer.source === SEA_FLOOR_SOURCE)
        ).toBe(true);
    });

    it("keeps land clear in the depth colours", () => {
        const [colour] = seaFloorLayers("terrain", 1);
        const ramp = (colour.paint as Record<string, unknown[]>)["color-relief-color"];
        expect(ramp.slice(-2)).toEqual([0, "rgba(0, 0, 0, 0)"]);
    });

    it("draws one picture layer for a WMS source", () => {
        const layers = seaFloorLayers("gebco", 0.4);
        expect(layers).toHaveLength(1);
        expect(layers[0].type).toBe("raster");
        expect(layers[0].paint).toEqual({ "raster-opacity": 0.4 });
    });

    it("gives every layer the sea floor prefix", () => {
        for (const id of SEA_FLOOR_IDS) {
            for (const layer of seaFloorLayers(id, 1))
                expect(layer.id.startsWith(SEA_FLOOR_PREFIX)).toBe(true);
        }
    });
});

describe("SEA_FLOOR_SOURCES", () => {
    it("asks the WMS sources for Web Mercator tiles", () => {
        for (const id of ["gebco", "emodnet"] as const) {
            const source = SEA_FLOOR_SOURCES[id] as { tiles: string[] };
            expect(source.tiles[0]).toContain("crs=EPSG:3857");
            expect(source.tiles[0]).toContain("bbox={bbox-epsg-3857}");
        }
    });

    it("asks EMODnet only for tiles in its cover", () => {
        expect((SEA_FLOOR_SOURCES.emodnet as { bounds?: number[] }).bounds).toEqual([
            -70.5, 11, 43, 85.05
        ]);
    });
});

describe("hillshadePaint", () => {
    it("puts the opacity into the colour alpha", () => {
        expect(hillshadePaint(0)["hillshade-shadow-color"]).toBe("rgba(0, 0, 0, 0)");
        expect(hillshadePaint(1)["hillshade-shadow-color"]).toBe("rgba(0, 0, 0, 0.55)");
    });
});

describe("normalise", () => {
    it("reads a stored choice safely", () => {
        expect(normaliseSeaFloor("emodnet")).toBe("emodnet");
        expect(normaliseSeaFloor("off")).toBe("off");
        expect(normaliseSeaFloor(undefined)).toBe(DEFAULT_SEA_FLOOR);
        expect(normaliseSeaFloor("mars")).toBe(DEFAULT_SEA_FLOOR);
    });

    it("reads a stored opacity safely", () => {
        expect(normaliseSeaFloorOpacity(0.3)).toBe(0.3);
        expect(normaliseSeaFloorOpacity(2)).toBe(DEFAULT_SEA_FLOOR_OPACITY);
        expect(normaliseSeaFloorOpacity(undefined)).toBe(DEFAULT_SEA_FLOOR_OPACITY);
    });
});
