/**
 * The base map of the theme.
 *
 * Each theme has its own style URL setting. An empty URL uses the default map of
 * that theme.
 *
 * `map.setStyle` removes every source and layer that the app added. Terra Draw
 * and the area preview then lose their sources, and Terra Draw throws on its next
 * update. {@link keepAppLayers} copies them into the new style. A new MapLibre
 * source needs an id with one of {@link APP_LAYER_PREFIXES}, or a theme switch
 * deletes it.
 */

import type { Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import { SEA_FLOOR_PREFIX } from "./bathymetry";
import type { Readable } from "svelte/store";
import { DEFAULT_SETTINGS, type BeaconStudioSettings, type ResolvedTheme } from "@/stores/settings";

/** The style URL of the base map for each theme. */
export interface BasemapUrls {
    light: string;
    dark: string;
}

/** The source of the drawn area. `MapDrawTools` adds it, with its layers. */
export const SELECTION_PREVIEW_SOURCE = "spatial-selection-preview";

/** The source of the coastline. Its layers share the prefix. */
export const COASTLINE_SOURCE = "app-coastline";

/** The id prefixes of the sources and layers that the app adds. `td-` is Terra Draw. */
export const APP_LAYER_PREFIXES = ["td-", "spatial-selection-", COASTLINE_SOURCE] as const;

/**
 * The base map URLs of the settings. An empty URL gives the default map of that
 * theme.
 */
export function basemapUrlsOf(
    settings: Pick<BeaconStudioSettings, "mapStyleUrl" | "mapStyleUrlDark">
): BasemapUrls {
    const light = settings.mapStyleUrl.trim() || DEFAULT_SETTINGS.mapStyleUrl;
    const dark = settings.mapStyleUrlDark.trim() || DEFAULT_SETTINGS.mapStyleUrlDark;
    return { light, dark };
}

/** The style URL of the base map for a theme. */
export function basemapUrl(urls: BasemapUrls, theme: ResolvedTheme): string {
    if (theme === "dark") return urls.dark;
    return urls.light;
}

function isAppId(id: string): boolean {
    return APP_LAYER_PREFIXES.some((prefix) => id.startsWith(prefix));
}

/**
 * The layer that the data points go below: the first layer above the last fill
 * of the base map. The borders, the roads on top and the labels then stay
 * visible over the points. Undefined puts the points on top.
 */
export function pointsBeforeLayerId(
    layers: readonly { id: string; type: string }[]
): string | undefined {
    let lastFill = -1;
    layers.forEach((layer, index) => {
        if (layer.type === "fill" && !isAppId(layer.id)) lastFill = index;
    });
    // The sea floor lies on the fills, under the points.
    let next = lastFill + 1;
    while (layers[next]?.id.startsWith(SEA_FLOOR_PREFIX)) next++;
    return layers[next]?.id;
}

/**
 * The layer that the coastline goes below: the first layer of the draw tools.
 * The drawn area then stays on top. Undefined puts the coastline on top.
 */
export function coastlineBeforeLayerId(layers: readonly { id: string }[]): string | undefined {
    return layers.find((layer) => isAppId(layer.id) && !layer.id.startsWith(COASTLINE_SOURCE))?.id;
}

/**
 * A MapLibre `transformStyle`: copy the sources and layers of the app from the
 * previous style to the top of the next one, and keep the projection. The sea
 * floor goes under the place of the points instead. deck.gl adds its own layers again.
 */
export function keepAppLayers(
    previous: StyleSpecification | undefined,
    next: StyleSpecification
): StyleSpecification {
    if (!previous) return next;

    const isSeaFloor = (id: string) => id.startsWith(SEA_FLOOR_PREFIX);
    const sources = Object.entries(previous.sources).filter(
        ([id]) => isAppId(id) || isSeaFloor(id)
    );
    const layers = previous.layers.filter(
        (layer) => isAppId(layer.id) && !next.layers.some((own) => own.id === layer.id)
    );
    const seaFloor = previous.layers.filter((layer) => isSeaFloor(layer.id));
    const base = next.layers.filter((layer) => !isSeaFloor(layer.id));
    let at = base.findIndex((layer) => layer.id === pointsBeforeLayerId(base));
    if (at < 0) at = base.length;

    const result: StyleSpecification = {
        ...next,
        sources: { ...next.sources, ...Object.fromEntries(sources) },
        layers: [...base.slice(0, at), ...seaFloor, ...base.slice(at), ...layers]
    };
    // The globe of the user outlives a theme switch.
    if (previous.projection) result.projection = previous.projection;
    return result;
}

/**
 * Switch the base map of `map` when the theme changes. `urls` are the settings
 * that the map started with. Returns the stop function.
 */
export function followBasemapTheme(
    map: MapLibreMap,
    urls: BasemapUrls,
    theme: Readable<ResolvedTheme>
): () => void {
    let current: string | null = null;

    return theme.subscribe((value) => {
        const next = basemapUrl(urls, value);
        // The first call reports the theme that the map started with.
        if (current !== null && next !== current) {
            map.setStyle(next, { transformStyle: keepAppLayers });
        }
        current = next;
    });
}
