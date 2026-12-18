import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { writable } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import {
    basemapUrl,
    basemapUrlsOf,
    followBasemapTheme,
    keepAppLayers,
    pointsBeforeLayerId,
    coastlineBeforeLayerId,
    COASTLINE_SOURCE,
    SELECTION_PREVIEW_SOURCE,
    type BasemapUrls
} from "../basemap";
import { DEFAULT_SETTINGS, type ResolvedTheme } from "@/stores/settings";

const LIGHT_URL = "https://example.com/light.json";
const DARK_URL = "https://example.com/dark.json";
const URLS: BasemapUrls = { light: LIGHT_URL, dark: DARK_URL };

function style(sources: string[], layers: LayerSpecification[]): StyleSpecification {
    return {
        version: 8,
        sources: Object.fromEntries(
            sources.map((id) => [
                id,
                { type: "geojson", data: { type: "FeatureCollection", features: [] } }
            ])
        ),
        layers
    };
}

function lineLayer(id: string, source: string): LayerSpecification {
    return { id, type: "line", source };
}

describe("basemapUrlsOf", () => {
    it("reads the default URL of each theme", () => {
        expect(basemapUrlsOf(DEFAULT_SETTINGS)).toEqual({
            light: DEFAULT_SETTINGS.mapStyleUrl,
            dark: DEFAULT_SETTINGS.mapStyleUrlDark
        });
    });

    it("trims each URL", () => {
        expect(
            basemapUrlsOf({ mapStyleUrl: ` ${LIGHT_URL} `, mapStyleUrlDark: ` ${DARK_URL}\n` })
        ).toEqual(URLS);
    });

    it("uses the default dark map when the dark URL is empty", () => {
        expect(basemapUrlsOf({ mapStyleUrl: LIGHT_URL, mapStyleUrlDark: " " })).toEqual({
            light: LIGHT_URL,
            dark: DEFAULT_SETTINGS.mapStyleUrlDark
        });
    });

    it("uses the default map of each theme when both URLs are empty", () => {
        expect(basemapUrlsOf({ mapStyleUrl: "", mapStyleUrlDark: "" })).toEqual({
            light: DEFAULT_SETTINGS.mapStyleUrl,
            dark: DEFAULT_SETTINGS.mapStyleUrlDark
        });
    });
});

describe("basemapUrl", () => {
    it("gives the URL of the theme", () => {
        expect(basemapUrl(URLS, "light")).toBe(LIGHT_URL);
        expect(basemapUrl(URLS, "dark")).toBe(DARK_URL);
    });
});

describe("keepAppLayers", () => {
    const previous = style(
        ["carto", "td-polygon", SELECTION_PREVIEW_SOURCE],
        [
            lineLayer("roads", "carto"),
            lineLayer("td-polygon-outline", "td-polygon"),
            lineLayer(`${SELECTION_PREVIEW_SOURCE}-line`, SELECTION_PREVIEW_SOURCE)
        ]
    );
    const next = style(["carto"], [lineLayer("water", "carto")]);

    it("copies the Terra Draw and preview sources and layers to the top of the new style", () => {
        const result = keepAppLayers(previous, next);
        expect(Object.keys(result.sources)).toEqual([
            "carto",
            "td-polygon",
            SELECTION_PREVIEW_SOURCE
        ]);
        expect(result.layers.map((layer) => layer.id)).toEqual([
            "water",
            "td-polygon-outline",
            `${SELECTION_PREVIEW_SOURCE}-line`
        ]);
        expect(result.sources.carto).toBe(next.sources.carto);
    });

    it("copies no base map layer of the previous style", () => {
        const ids = keepAppLayers(previous, next).layers.map((layer) => layer.id);
        expect(ids).not.toContain("roads");
    });

    it("keeps the globe projection of the previous style", () => {
        const globe = { ...previous, projection: { type: "globe" } } as StyleSpecification;
        expect(keepAppLayers(globe, next).projection).toEqual({ type: "globe" });
    });

    it("keeps the projection of the new style when the previous style has none", () => {
        expect(keepAppLayers(previous, next).projection).toBeUndefined();
    });

    it("returns the new style when there is no previous style", () => {
        expect(keepAppLayers(undefined, next)).toBe(next);
    });
});

describe("keepAppLayers and the sea floor", () => {
    it("puts the sea floor under the place of the points in the next style", () => {
        const previous = {
            version: 8,
            sources: { "sea-floor-source": { type: "raster-dem", tiles: [] } },
            layers: [
                { id: "water", type: "fill", source: "carto" },
                { id: "sea-floor-shade", type: "hillshade", source: "sea-floor-source" },
                { id: "boundary", type: "line", source: "carto" }
            ]
        } as unknown as StyleSpecification;
        const next = {
            version: 8,
            sources: {},
            layers: [
                { id: "water", type: "fill", source: "carto" },
                { id: "boundary", type: "line", source: "carto" },
                { id: "label", type: "symbol", source: "carto" }
            ]
        } as unknown as StyleSpecification;

        const result = keepAppLayers(previous, next);
        expect(result.layers.map((layer) => layer.id)).toEqual([
            "water",
            "sea-floor-shade",
            "boundary",
            "label"
        ]);
        expect(Object.keys(result.sources)).toContain("sea-floor-source");
    });
});

describe("pointsBeforeLayerId", () => {
    it("gives the first layer above the last base map fill", () => {
        const layers = [
            { id: "background", type: "background" },
            { id: "water", type: "fill" },
            { id: "road", type: "line" },
            { id: "building", type: "fill" },
            { id: "boundary_country", type: "line" },
            { id: "label", type: "symbol" }
        ];
        expect(pointsBeforeLayerId(layers)).toBe("boundary_country");
    });

    it("keeps the points above the sea floor", () => {
        const layers = [
            { id: "water", type: "fill" },
            { id: "sea-floor-colour", type: "color-relief" },
            { id: "sea-floor-shade", type: "hillshade" },
            { id: "boundary_country", type: "line" }
        ];
        expect(pointsBeforeLayerId(layers)).toBe("boundary_country");
    });

    it("ignores the fill layers of the app", () => {
        const layers = [
            { id: "water", type: "fill" },
            { id: "boundary", type: "line" },
            { id: "td-polygon", type: "fill" }
        ];
        expect(pointsBeforeLayerId(layers)).toBe("boundary");
    });

    it("gives undefined when the last layer is a fill", () => {
        expect(pointsBeforeLayerId([{ id: "water", type: "fill" }])).toBeUndefined();
    });
});

describe("coastlineBeforeLayerId", () => {
    it("gives the first draw tool layer", () => {
        const layers = [
            { id: "water" },
            { id: `${COASTLINE_SOURCE}-line` },
            { id: "td-polygon" },
            { id: `${SELECTION_PREVIEW_SOURCE}-line` }
        ];
        expect(coastlineBeforeLayerId(layers)).toBe("td-polygon");
    });

    it("gives undefined without draw tool layers", () => {
        expect(
            coastlineBeforeLayerId([{ id: "water" }, { id: `${COASTLINE_SOURCE}-line` }])
        ).toBeUndefined();
    });
});

describe("followBasemapTheme", () => {
    function fakeMap() {
        return { setStyle: vi.fn() } as unknown as Parameters<typeof followBasemapTheme>[0] & {
            setStyle: ReturnType<typeof vi.fn>;
        };
    }

    it("switches the map when the theme changes", () => {
        const theme = writable<ResolvedTheme>("light");
        const map = fakeMap();
        const stop = followBasemapTheme(map, URLS, theme);

        expect(map.setStyle).not.toHaveBeenCalled();
        theme.set("dark");
        expect(map.setStyle).toHaveBeenCalledWith(DARK_URL, {
            transformStyle: keepAppLayers
        });

        stop();
        theme.set("light");
        expect(map.setStyle).toHaveBeenCalledTimes(1);
    });

    it("leaves the map alone when both themes use one URL", () => {
        const theme = writable<ResolvedTheme>("light");
        const map = fakeMap();
        followBasemapTheme(map, { light: LIGHT_URL, dark: LIGHT_URL }, theme);
        theme.set("dark");
        expect(map.setStyle).not.toHaveBeenCalled();
    });
});
