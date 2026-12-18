import { describe, expect, it } from "vitest";
import { normalisePointScale, pointRadius } from "../point-style";

describe("normalisePointScale", () => {
    it("keeps a value in range", () => {
        expect(normalisePointScale(2.5)).toBe(2.5);
    });

    it("clamps to the range", () => {
        expect(normalisePointScale(10)).toBe(4);
        expect(normalisePointScale(0.1)).toBe(0.25);
    });

    it.each([undefined, null, 0, -1, NaN, Infinity, "2"])("reads %s as 1", (value) => {
        expect(normalisePointScale(value)).toBe(1);
    });
});

describe("pointRadius", () => {
    it("gives the scattered defaults at 1x", () => {
        expect(pointRadius(null, 1)).toEqual({
            radius: 100,
            radiusMinPixels: 3,
            radiusMaxPixels: 20
        });
    });

    it("scales the pixel limits of scattered points", () => {
        expect(pointRadius(null, 2)).toEqual({
            radius: 200,
            radiusMinPixels: 6,
            radiusMaxPixels: 40
        });
    });

    it("scales only the radius of grid cells", () => {
        expect(pointRadius(5000, 2)).toEqual({
            radius: 10000,
            radiusMinPixels: 1,
            radiusMaxPixels: Number.MAX_SAFE_INTEGER
        });
    });
});
