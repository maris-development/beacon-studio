/**
 * The sea floor under the map points: a choice of bathymetry sources, and the
 * MapLibre sources and layers that draw each one.
 *
 * The ids carry no `APP_LAYER_PREFIXES` prefix on purpose. `keepAppLayers` puts
 * an app layer on top of the new style, but it puts the sea floor under the points.
 */

import type { LayerSpecification, SourceSpecification } from "maplibre-gl";

export const SEA_FLOOR_PREFIX = "sea-floor";
export const SEA_FLOOR_SOURCE = `${SEA_FLOOR_PREFIX}-source`;

export const SEA_FLOOR_IDS = ["terrain", "gebco", "emodnet"] as const;
export type SeaFloorId = (typeof SEA_FLOOR_IDS)[number];
/** A source id, or `off` for no sea floor. */
export type SeaFloorChoice = SeaFloorId | "off";

export const DEFAULT_SEA_FLOOR: SeaFloorChoice = "terrain";
export const DEFAULT_SEA_FLOOR_OPACITY = 0.7;

/** A WMS `GetMap` URL for MapLibre tiles in Web Mercator. */
function wmsTiles(base: string, layers: string): string {
    return `${base}?service=WMS&version=1.3.0&request=GetMap&layers=${layers}&styles=&crs=EPSG:3857&bbox={bbox-epsg-3857}&width=256&height=256&format=image/png&transparent=true`;
}

/** The MapLibre source of each choice. The terrain tiles hold heights; the others are pictures. */
export const SEA_FLOOR_SOURCES: Record<SeaFloorId, SourceSpecification> = {
    // Open elevation tiles of land and sea floor (SRTM, GEBCO, ETOPO1 and others), in the Terrarium encoding.
    terrain: {
        type: "raster-dem",
        tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
        encoding: "terrarium",
        tileSize: 256,
        maxzoom: 12,
        attribution: "Terrain tiles: Mapzen, AWS Open Data"
    },
    gebco: {
        type: "raster",
        tiles: [wmsTiles("https://wms.gebco.net/mapserv", "GEBCO_LATEST")],
        tileSize: 256,
        attribution: "GEBCO Compilation Group, GEBCO Grid"
    },
    // European seas only. The rest of the world stays empty.
    emodnet: {
        type: "raster",
        tiles: [wmsTiles("https://ows.emodnet-bathymetry.eu/wms", "emodnet:mean")],
        tileSize: 256,
        // The cover of the layer (its WMS capabilities), so no tile is asked outside it.
        bounds: [-70.5, 11, 43, 85.05],
        attribution: "EMODnet Bathymetry Consortium"
    }
};

/**
 * Depth colours in metres, deep to shallow. Land (0 m and up) stays clear, so the base map shows.
 * A canvas cannot read a CSS variable, so these are plain colours, like `BASEMAP_THEME_COLORS`.
 */
const DEPTH_COLOURS: [number, string][] = [
    [-11000, "#050d1f"],
    [-6000, "#0a2140"],
    [-4000, "#103663"],
    [-2500, "#174c85"],
    [-1000, "#2463a0"],
    [-200, "#3b82b8"],
    [-50, "#6aa7d2"],
    [-1, "#9cc8e6"]
];

/** The MapLibre layers of a choice, at an opacity from 0 to 1. */
export function seaFloorLayers(id: SeaFloorId, opacity: number): LayerSpecification[] {
    if (id !== "terrain") {
        return [
            {
                id: `${SEA_FLOOR_PREFIX}-picture`,
                type: "raster",
                source: SEA_FLOOR_SOURCE,
                paint: { "raster-opacity": opacity }
            }
        ];
    }

    const ramp: (number | string)[] = [];
    for (const [depth, colour] of DEPTH_COLOURS) ramp.push(depth, colour);
    ramp.push(0, "rgba(0, 0, 0, 0)");

    return [
        {
            id: `${SEA_FLOOR_PREFIX}-colour`,
            type: "color-relief",
            source: SEA_FLOOR_SOURCE,
            paint: {
                "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...ramp] as never,
                "color-relief-opacity": opacity
            }
        },
        {
            id: `${SEA_FLOOR_PREFIX}-shade`,
            type: "hillshade",
            source: SEA_FLOOR_SOURCE,
            paint: hillshadePaint(opacity)
        }
    ];
}

/** Hillshade has no opacity of its own, so the opacity goes into the alpha of its colours. */
export function hillshadePaint(opacity: number): {
    "hillshade-exaggeration": number;
    "hillshade-shadow-color": string;
    "hillshade-highlight-color": string;
    "hillshade-accent-color": string;
} {
    return {
        "hillshade-exaggeration": 0.6,
        "hillshade-shadow-color": `rgba(0, 0, 0, ${round(0.55 * opacity)})`,
        "hillshade-highlight-color": `rgba(255, 255, 255, ${round(0.25 * opacity)})`,
        "hillshade-accent-color": `rgba(0, 0, 0, ${round(0.2 * opacity)})`
    };
}

function round(value: number): number {
    return Math.round(value * 1000) / 1000;
}

/** A stored choice, read safely: a missing or unknown value gives the default. */
export function normaliseSeaFloor(value: unknown): SeaFloorChoice {
    if (value === "off") return "off";
    if (SEA_FLOOR_IDS.includes(value as SeaFloorId)) return value as SeaFloorId;
    return DEFAULT_SEA_FLOOR;
}

/** A stored opacity, read safely: a missing value or one outside 0..1 gives the default. */
export function normaliseSeaFloorOpacity(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        return DEFAULT_SEA_FLOOR_OPACITY;
    }
    return value;
}
