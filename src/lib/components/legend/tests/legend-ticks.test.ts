import { describe, expect, it } from "vitest";
import { categoryTicks, labelTicks, numericTicks } from "../legend-ticks";

describe("labelTicks", () => {
    it("labels each tick", () => {
        expect(labelTicks(numericTicks(0, 100, false), String).map((tick) => tick.label)).toEqual([
            "0",
            "25",
            "50",
            "75",
            "100"
        ]);
    });

    it("drops a label equal to the label before it", () => {
        const ticks = numericTicks(1_000_000, 1_000_400, false);
        expect(labelTicks(ticks, () => "1M")).toEqual([{ position: 0, label: "1M" }]);
    });

    it("keeps a label that repeats after another label", () => {
        const labels = ["a", "b", "a"];
        const ticks = numericTicks(0, 1, true);
        expect(labelTicks(ticks, () => labels.shift()!).map((tick) => tick.label)).toEqual([
            "a",
            "b",
            "a"
        ]);
    });
});

describe("numericTicks", () => {
    it("gives 5 ticks for numbers", () => {
        expect(numericTicks(0, 100, false)).toEqual([
            { position: 0, value: 0 },
            { position: 0.25, value: 25 },
            { position: 0.5, value: 50 },
            { position: 0.75, value: 75 },
            { position: 1, value: 100 }
        ]);
    });

    it("gives 3 ticks for dates", () => {
        expect(numericTicks(0, 1000, true).map((tick) => tick.position)).toEqual([0, 0.5, 1]);
    });

    it("gives one centred tick when min equals max", () => {
        expect(numericTicks(7, 7, false)).toEqual([{ position: 0.5, value: 7 }]);
    });

    it("keeps the order of positions when min is above max", () => {
        expect(numericTicks(10, 0, false).map((tick) => tick.value)).toEqual([10, 7.5, 5, 2.5, 0]);
    });

    it.each([
        [NaN, 1],
        [0, Infinity]
    ])("gives no ticks for %s..%s", (min, max) => {
        expect(numericTicks(min, max, false)).toEqual([]);
    });
});

describe("categoryTicks", () => {
    it("gives the first and last category", () => {
        expect(categoryTicks(["a", "b", "c"])).toEqual([
            { position: 0, value: "a" },
            { position: 1, value: "c" }
        ]);
    });

    it("gives one centred tick for one category", () => {
        expect(categoryTicks(["a"])).toEqual([{ position: 0.5, value: "a" }]);
    });

    it("gives no tick for no categories", () => {
        expect(categoryTicks([])).toEqual([]);
    });
});
