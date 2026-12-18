/**
 * The step of a regular grid, for example ERA5 at 0.25 degree. The map sizes
 * each point to its grid cell, so the cells join into one field.
 */

/** The step in degrees on each axis. */
export interface GridSpacing {
    latitude: number;
    longitude: number;
}

/** Meters in one degree of latitude. */
export const METERS_PER_DEGREE = 111_320;

/** The most values that one axis reads. A larger column is sampled. */
const MAX_SAMPLES = 200_000;
/** Spreads the samples. A plain stride can skip whole grid columns. */
const SAMPLE_PRIME = 1_000_003;
/** Values closer than this are the same value. */
const PRECISION = 1e6;
/** A grid needs at least this many distinct values on an axis. */
const MIN_DISTINCT = 3;
/** The share of the neighbour steps that must equal the grid step. */
const MIN_REGULAR_SHARE = 0.6;

/** A column of numbers that can hold null. */
export interface NumberColumn {
    readonly length: number;
    get(index: number): number | null | undefined;
}

/**
 * The step of one axis: the most common step between neighbour values. Null
 * when the values do not lie on a regular grid.
 */
export function axisStep(column: NumberColumn): number | null {
    const samples = Math.min(column.length, MAX_SAMPLES);
    const sampled = samples < column.length;
    const distinct = new Set<number>();

    for (let sample = 0; sample < samples; sample++) {
        let index = sample;
        if (sampled) index = (sample * SAMPLE_PRIME) % column.length;
        const value = column.get(index);
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        distinct.add(Math.round(value * PRECISION));
    }

    if (distinct.size < MIN_DISTINCT) return null;

    const sorted = Float64Array.from(distinct).sort();
    const counts = new Map<number, number>();
    for (let index = 1; index < sorted.length; index++) {
        const step = sorted[index] - sorted[index - 1];
        counts.set(step, (counts.get(step) ?? 0) + 1);
    }

    let best = 0;
    let bestCount = 0;
    for (const [step, count] of counts) {
        if (count > bestCount) {
            best = step;
            bestCount = count;
        }
    }

    if (bestCount < (sorted.length - 1) * MIN_REGULAR_SHARE) return null;
    return best / PRECISION;
}

/** The grid step of a latitude and a longitude column. Null for scattered points. */
export function gridSpacing(latitudes: NumberColumn, longitudes: NumberColumn): GridSpacing | null {
    const latitude = axisStep(latitudes);
    if (latitude === null) return null;

    const longitude = axisStep(longitudes);
    if (longitude === null) return null;

    return { latitude, longitude };
}

/**
 * The radius in meters of a circle that covers one grid cell: half the
 * diagonal. A degree of longitude is longest at the equator, so the circle
 * covers the cell at every latitude.
 */
export function cellRadiusMeters(spacing: GridSpacing): number {
    return (Math.hypot(spacing.latitude, spacing.longitude) / 2) * METERS_PER_DEGREE;
}
