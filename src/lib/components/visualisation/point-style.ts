/** The size factor of the map points. 1 is the default size. */
export const POINT_SCALE_MIN = 0.25;
export const POINT_SCALE_MAX = 4;
export const POINT_SCALE_STEP = 0.25;
export const DEFAULT_POINT_SCALE = 1;

/** The opacity of the map points, from 0 to 1. */
export const DEFAULT_OPACITY = 1;

/** A stored size factor. A value that is not a positive finite number reads as the default. */
export function normalisePointScale(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
        return DEFAULT_POINT_SCALE;
    return Math.min(POINT_SCALE_MAX, Math.max(POINT_SCALE_MIN, value));
}

export interface PointRadius {
    radius: number;
    radiusMinPixels: number;
    radiusMaxPixels: number;
}

/**
 * The radius of the points layer. A grid cell fills its cell at every zoom, so
 * it has no pixel limits. A scattered point stays easy to see.
 */
export function pointRadius(gridRadius: number | null, scale: number): PointRadius {
    if (gridRadius !== null) {
        return {
            radius: gridRadius * scale,
            radiusMinPixels: 1,
            radiusMaxPixels: Number.MAX_SAFE_INTEGER
        };
    }

    return {
        radius: 100 * scale,
        radiusMinPixels: 3 * scale,
        radiusMaxPixels: 20 * scale
    };
}
