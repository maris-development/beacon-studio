import { describe, expect, it } from "vitest";
import { CELL_LIMIT, modelRows, summariseColumns } from "../summarise";

describe("summariseColumns", () => {
    it("summarises numbers", () => {
        const rows = [{ a: 3 }, { a: 1 }, { a: null }];
        expect(summariseColumns(["a"], rows)).toEqual([{ name: "a", min: 1, max: 3, nulls: 1 }]);
    });

    it("summarises bigints and dates", () => {
        const big = summariseColumns(["a"], [{ a: 10n }, { a: 2n }]);
        expect(big[0]).toEqual({ name: "a", min: 2, max: 10, nulls: 0 });
        const early = new Date("2020-01-01T00:00:00Z");
        const late = new Date("2021-06-01T12:00:00Z");
        const dates = summariseColumns(["t"], [{ t: late }, { t: early }]);
        expect(dates[0]).toEqual({
            name: "t",
            min: "2020-01-01T00:00:00.000Z",
            max: "2021-06-01T12:00:00.000Z",
            nulls: 0
        });
    });

    it("summarises text", () => {
        const result = summariseColumns(["s"], [{ s: "b" }, { s: "a" }]);
        expect(result[0]).toMatchObject({ min: "a", max: "b" });
    });

    it("cuts long cell values", () => {
        const long = "x".repeat(1000);
        const cut = "x".repeat(CELL_LIMIT) + "…";
        expect(modelRows([{ s: long }], 20)[0].s).toBe(cut);
        const summary = summariseColumns(["s"], [{ s: long }]);
        expect(summary[0].min).toBe(cut);
        expect(summary[0].max).toBe(cut);
    });

    it("writes a binary value as its size", () => {
        expect(modelRows([{ b: new Uint8Array(5000) }], 20)[0].b).toBe("<5000 bytes>");
    });

    it("keeps at most 20 rows", () => {
        const rows = Array.from({ length: 30 }, (_value, index) => ({ a: index }));
        expect(modelRows(rows, 20)).toHaveLength(20);
    });

    it("writes nested objects as cut JSON text", () => {
        const cell = modelRows([{ o: { k: 1 } }], 20)[0].o;
        expect(cell).toBe('{"k":1}');
    });
});
