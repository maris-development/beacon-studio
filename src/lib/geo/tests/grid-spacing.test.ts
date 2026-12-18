import { describe, expect, it } from "vitest";
import {
    axisStep,
    cellRadiusMeters,
    gridSpacing,
    METERS_PER_DEGREE,
    type NumberColumn
} from "../grid-spacing";

function column(values: (number | null)[]): NumberColumn {
    return { length: values.length, get: (index) => values[index] };
}

/** Every pair of a latitude and a longitude grid, as two columns. */
function grid(latitudes: number[], longitudes: number[]): [NumberColumn, NumberColumn] {
    const lat: number[] = [];
    const lon: number[] = [];
    for (const y of latitudes) {
        for (const x of longitudes) {
            lat.push(y);
            lon.push(x);
        }
    }
    return [column(lat), column(lon)];
}

function range(start: number, end: number, step: number): number[] {
    const values: number[] = [];
    for (let value = start; value <= end + step / 2; value += step) values.push(value);
    return values;
}

describe("axisStep", () => {
    it("finds the step of a regular axis", () => {
        expect(axisStep(column(range(-90, 90, 0.25)))).toBeCloseTo(0.25);
    });

    it("ignores null and NaN", () => {
        expect(axisStep(column([0, null, 1, NaN, 2, 3]))).toBe(1);
    });

    it("returns null for scattered values", () => {
        expect(axisStep(column([0, 0.13, 0.9, 1.07, 2.5, 4.01, 4.4]))).toBeNull();
    });

    it("returns null for too few distinct values", () => {
        expect(axisStep(column([1, 1, 2, 2]))).toBeNull();
    });

    it("finds the step of a large grid that it samples", () => {
        const [, lon] = grid(range(-90, 90, 0.25), range(0, 359.75, 0.25));
        expect(lon.length).toBeGreaterThan(1_000_000);
        expect(axisStep(lon)).toBeCloseTo(0.25);
    });

    it("accepts a grid with some missing cells", () => {
        const values = range(0, 10, 0.5).filter((value) => value !== 3 && value !== 7);
        expect(axisStep(column(values))).toBeCloseTo(0.5);
    });
});

describe("gridSpacing", () => {
    it("finds both steps of a grid", () => {
        const [lat, lon] = grid(range(-10, 10, 0.25), range(0, 20, 0.5));
        const spacing = gridSpacing(lat, lon);
        expect(spacing?.latitude).toBeCloseTo(0.25);
        expect(spacing?.longitude).toBeCloseTo(0.5);
    });

    it("returns null when one axis is scattered", () => {
        const lat = column([0, 1, 2, 3, 4, 5]);
        const lon = column([0, 0.13, 0.9, 1.07, 2.5, 4.01]);
        expect(gridSpacing(lat, lon)).toBeNull();
    });
});

describe("cellRadiusMeters", () => {
    it("gives half the cell diagonal", () => {
        expect(cellRadiusMeters({ latitude: 1, longitude: 1 })).toBeCloseTo(
            (Math.SQRT2 / 2) * METERS_PER_DEGREE
        );
    });
});
