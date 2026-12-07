import { describe, expect, it } from "vitest";
import { paletteIndex } from "../palettes";

describe("paletteIndex for ranked text values", () => {
    it("spreads the ranks evenly from the start to the end", () => {
        expect([0, 1, 2].map((rank) => paletteIndex(rank, 0, 2, false))).toEqual([0, 128, 255]);
    });

    it("gives one value the middle colour", () => {
        expect(paletteIndex(0, 0, 0, false)).toBe(128);
    });

    it("turns the order around on reverse", () => {
        expect([0, 1, 2].map((rank) => paletteIndex(rank, 0, 2, true))).toEqual([255, 128, 0]);
    });
});
