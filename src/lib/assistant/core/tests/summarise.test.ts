import { describe, expect, it } from "vitest";
import type { PreviewRows, ValueFormat } from "../host-api";
import { MODEL_TEXT_LIMIT, modelRows, summariseColumns } from "../summarise";

function previewOf(rows: Record<string, unknown>[], kinds: ValueFormat[] = []): PreviewRows {
    const columns = Object.keys(rows[0] ?? {});
    return {
        columns,
        kinds: columns.map((_name, index) => kinds[index] ?? "other"),
        rows,
        truncated: false
    };
}

describe("summariseColumns", () => {
    it("summarises numbers", () => {
        const rows = [{ a: 3 }, { a: 1 }, { a: null }];
        expect(summariseColumns(previewOf(rows))).toEqual([
            { name: "a", min: 1, max: 3, nulls: 1 }
        ]);
    });

    it("summarises bigints and dates", () => {
        const big = summariseColumns(previewOf([{ a: 10n }, { a: 2n }]));
        expect(big[0]).toEqual({ name: "a", min: 2, max: 10, nulls: 0 });
        const early = new Date("2020-01-01T00:00:00Z");
        const late = new Date("2021-06-01T12:00:00Z");
        const dates = summariseColumns(previewOf([{ t: late }, { t: early }]));
        expect(dates[0]).toEqual({
            name: "t",
            min: "2020-01-01T00:00:00.000Z",
            max: "2021-06-01T12:00:00.000Z",
            nulls: 0
        });
    });

    it("writes a date column as YYYY-MM-DD", () => {
        const rows = [{ d: 1329350400000 }, { d: 1339718400000 }];
        const summary = summariseColumns(previewOf(rows, ["date"]));
        expect(summary[0]).toMatchObject({ min: "2012-02-16", max: "2012-06-15" });
        expect(modelRows(previewOf(rows, ["date"]), 20)[0].d).toBe("2012-02-16");
    });

    it("writes a timestamp column as ISO text", () => {
        const rows = [{ t: 1329350400000 }];
        expect(modelRows(previewOf(rows, ["timestamp"]), 20)[0].t).toBe("2012-02-16T00:00:00.000Z");
        expect(summariseColumns(previewOf(rows, ["timestamp"]))[0].min).toBe(
            "2012-02-16T00:00:00.000Z"
        );
    });

    it("reads a bigint date", () => {
        const rows = [{ d: 1329350400000n }];
        expect(modelRows(previewOf(rows, ["date"]), 20)[0].d).toBe("2012-02-16");
        expect(summariseColumns(previewOf(rows, ["date"]))[0].max).toBe("2012-02-16");
    });

    it("keeps numbers without kinds", () => {
        const rows = [{ d: 1329350400000 }];
        expect(modelRows(previewOf(rows), 20)[0].d).toBe(1329350400000);
        expect(summariseColumns(previewOf(rows))[0].min).toBe(1329350400000);
    });

    it("summarises text", () => {
        const result = summariseColumns(previewOf([{ s: "b" }, { s: "a" }]));
        expect(result[0]).toMatchObject({ min: "a", max: "b" });
    });

    it("cuts long cell values", () => {
        const long = "x".repeat(1000);
        const cut = "x".repeat(MODEL_TEXT_LIMIT) + "…";
        expect(modelRows(previewOf([{ s: long }]), 20)[0].s).toBe(cut);
        const summary = summariseColumns(previewOf([{ s: long }]));
        expect(summary[0].min).toBe(cut);
        expect(summary[0].max).toBe(cut);
    });

    it("writes a binary value as its size", () => {
        expect(modelRows(previewOf([{ b: new Uint8Array(5000) }]), 20)[0].b).toBe("<5000 bytes>");
    });

    it("keeps at most 20 rows", () => {
        const rows = Array.from({ length: 30 }, (_value, index) => ({ a: index }));
        expect(modelRows(previewOf(rows), 20)).toHaveLength(20);
    });

    it("writes nested objects as cut JSON text", () => {
        const cell = modelRows(previewOf([{ o: { k: 1 } }]), 20)[0].o;
        expect(cell).toBe('{"k":1}');
    });
});
