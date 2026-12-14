import { describe, expect, it } from "vitest";
import * as ApacheArrow from "apache-arrow";
import { ApacheArrowUtils } from "../arrow-utils";

const toText = ApacheArrowUtils.typedValueToString;

describe("typedValueToString", () => {
    it("shows a timestamp as an ISO string", () => {
        const millis = Date.UTC(1991, 1, 3, 19, 14, 0, 2);
        expect(toText(millis, new ApacheArrow.TimestampMillisecond())).toBe(
            "1991-02-03T19:14:00.002Z"
        );
    });

    it("shows a date as YYYY-MM-DD", () => {
        expect(toText(Date.UTC(2020, 5, 16), new ApacheArrow.DateDay())).toBe("2020-06-16");
    });

    it("keeps an out-of-range timestamp as a number", () => {
        expect(toText(Number.MAX_VALUE, new ApacheArrow.TimestampMillisecond())).toBe(
            String(Number.MAX_VALUE)
        );
    });

    it("shows a 32-bit float without float noise", () => {
        const type = new ApacheArrow.Float32();
        expect(toText(Math.fround(0.6), type)).toBe("0.6");
        expect(toText(Math.fround(47.5467), type)).toBe("47.5467");
        expect(toText(Math.fround(-1.5499999523162842), type)).toBe("-1.55");
    });

    it("keeps every digit of a 64-bit float", () => {
        expect(toText(0.6000000238418579, new ApacheArrow.Float64())).toBe("0.6000000238418579");
    });

    it("reads the value type of a dictionary", () => {
        const type = new ApacheArrow.Dictionary(new ApacheArrow.Float32(), new ApacheArrow.Int32());
        expect(toText(Math.fround(0.6), type)).toBe("0.6");
    });

    it("shows null as empty, and a bigint and an object as text", () => {
        expect(toText(null, new ApacheArrow.Utf8())).toBe("");
        expect(toText(12n, new ApacheArrow.Int64())).toBe("12");
        expect(toText({ a: 1n }, new ApacheArrow.Null())).toBe('{"a":"1"}');
    });

    it("keeps a null cell as null in a record", () => {
        const schema = new ApacheArrow.Schema([
            new ApacheArrow.Field("name", new ApacheArrow.Utf8()),
            new ApacheArrow.Field("depth", new ApacheArrow.Float32())
        ]);
        expect(ApacheArrowUtils.arrayToRecord([null, Math.fround(0.6)], schema)).toEqual({
            name: null,
            depth: "0.6"
        });
        expect(ApacheArrowUtils.arrayToRecord(["", undefined], schema)).toEqual({
            name: "",
            depth: null
        });
    });

    it("shows a struct as JSON", () => {
        const type = new ApacheArrow.Struct([]);
        expect(toText({ x: 1, y: 2 }, type)).toBe('{"x":1,"y":2}');
    });
});

describe("groupByCoordinate", () => {
    const group = (columns: Record<string, unknown[]>) => {
        const table = new ApacheArrow.Table({
            lat: ApacheArrow.vectorFromArray(columns.lat, new ApacheArrow.Float64()),
            lon: ApacheArrow.vectorFromArray(columns.lon, new ApacheArrow.Float64()),
            temp: ApacheArrow.vectorFromArray(columns.temp, new ApacheArrow.Float64()),
            name: ApacheArrow.vectorFromArray(columns.name, new ApacheArrow.Utf8())
        });
        const grouped = ApacheArrowUtils.groupByCoordinate(table, "lat", "lon", 3);
        return grouped.toArray().map((row) => row.toJSON());
    };

    it("takes the first present value of each column in a group", () => {
        const rows = group({
            lat: [61.32, 61.32, 62, 62],
            lon: [-56.396, -56.396, -50, -50],
            temp: [null, 7.172, null, 4.5],
            name: ["a", null, "c", "d"]
        });

        expect(rows).toEqual([
            { lat: 61.32, lon: -56.396, temp: 7.172, name: "a" },
            { lat: 62, lon: -50, temp: 4.5, name: "c" }
        ]);
    });

    it("keeps null when a group has no present value", () => {
        const rows = group({
            lat: [1, 1],
            lon: [2, 2],
            temp: [null, null],
            name: ["a", "b"]
        });

        expect(rows).toEqual([{ lat: 1, lon: 2, temp: null, name: "a" }]);
    });

    it("skips NaN as a missing value", () => {
        const rows = group({
            lat: [1, 1],
            lon: [2, 2],
            temp: [NaN, 3],
            name: ["a", "b"]
        });

        expect(rows[0].temp).toBe(3);
    });

    it("gives one row per rounded coordinate", () => {
        const rows = group({
            lat: [1.0001, 1.0002, 1.01, 1.0003],
            lon: [2, 2, 2, 2],
            temp: [1, 2, 3, 4],
            name: ["a", "b", "c", "d"]
        });

        expect(rows.map((row) => row.temp)).toEqual([1, 3]);
    });
});

describe("coordinateKey", () => {
    it("rounds both coordinates", () => {
        expect(ApacheArrowUtils.coordinateKey(1.00049, -2.5, 3)).toBe("1.000,-2.500");
    });

    it("gives null for a missing or non-finite coordinate", () => {
        expect(ApacheArrowUtils.coordinateKey(null, 2, 3)).toBeNull();
        expect(ApacheArrowUtils.coordinateKey(1, undefined, 3)).toBeNull();
        expect(ApacheArrowUtils.coordinateKey(NaN, 2, 3)).toBeNull();
        expect(ApacheArrowUtils.coordinateKey(1, Infinity, 3)).toBeNull();
    });
});

describe("groupByCoordinate with missing values", () => {
    const table = new ApacheArrow.Table({
        lat: ApacheArrow.vectorFromArray([null, 1, 1, NaN], new ApacheArrow.Float64()),
        lon: ApacheArrow.vectorFromArray([2, 2, 2, 2], new ApacheArrow.Float64()),
        empty: ApacheArrow.vectorFromArray([null, null, null, null], new ApacheArrow.Float64()),
        temp: ApacheArrow.vectorFromArray([9, null, 3, 8], new ApacheArrow.Float64())
    });

    it("leaves out a row without a coordinate", () => {
        const rows = ApacheArrowUtils.groupByCoordinate(table, "lat", "lon", 3)
            .toArray()
            .map((row) => row.toJSON());

        expect(rows).toEqual([{ lat: 1, lon: 2, empty: null, temp: 3 }]);
    });

    it("finds no rows for a missing search coordinate, and skips rows without one", () => {
        expect(ApacheArrowUtils.findSimilarRowsByLatLon(table, [NaN, 2], 3, "lat", "lon")).toEqual(
            []
        );
        expect(
            ApacheArrowUtils.findSimilarRowsByLatLon(table, [1, 2], 3, "lat", "lon")
        ).toHaveLength(2);
    });
});

describe("getColumnTextValues", () => {
    const valuesOf = (table: ApacheArrow.Table, column: string) =>
        ApacheArrowUtils.getColumnTextValues(table, column).values;

    it("returns the unique values sorted A to Z, without nulls", () => {
        const table = new ApacheArrow.Table({
            name: ApacheArrow.vectorFromArray(
                ["delta", "alpha", null, "charlie", "delta"],
                new ApacheArrow.Utf8()
            )
        });

        expect(valuesOf(table, "name")).toEqual(["alpha", "charlie", "delta"]);
    });

    it("treats values that differ only in case as one value, in its first form", () => {
        const table = new ApacheArrow.Table({
            name: ApacheArrow.vectorFromArray(
                ["ARGO_Float", "c", "argo_float", "B", "b"],
                new ApacheArrow.Utf8()
            )
        });

        expect(valuesOf(table, "name")).toEqual(["ARGO_Float", "B", "c"]);
    });

    it("sorts numbers in text by value", () => {
        const table = new ApacheArrow.Table({
            station: ApacheArrow.vectorFromArray(
                ["10", "2", "st-10", "st-2"],
                new ApacheArrow.Utf8()
            )
        });

        expect(valuesOf(table, "station")).toEqual(["2", "10", "st-2", "st-10"]);
    });

    it("returns no values for a column of nulls", () => {
        const table = new ApacheArrow.Table({
            name: ApacheArrow.vectorFromArray([null, null], new ApacheArrow.Utf8())
        });

        expect(ApacheArrowUtils.getColumnTextValues(table, "name")).toEqual({
            values: [],
            truncated: false
        });
    });

    it("reads a minus sign and a decimal point as text", () => {
        const table = new ApacheArrow.Table({
            value: ApacheArrow.vectorFromArray(["-10", "1.10", "-5", "1.5"], new ApacheArrow.Utf8())
        });

        expect(valuesOf(table, "value")).toEqual(["-5", "-10", "1.5", "1.10"]);
    });

    it("reads a dictionary column", () => {
        const type = new ApacheArrow.Dictionary(new ApacheArrow.Utf8(), new ApacheArrow.Int32());
        const table = new ApacheArrow.Table({
            station: ApacheArrow.vectorFromArray(["b", "a", "b", null], type)
        });

        expect(valuesOf(table, "station")).toEqual(["a", "b"]);
    });

    it("keys a boolean as text", () => {
        const table = new ApacheArrow.Table({
            flag: ApacheArrow.vectorFromArray([true, false, true], new ApacheArrow.Bool())
        });

        expect(valuesOf(table, "flag")).toEqual(["false", "true"]);
    });

    it("reports a column with more values than the limit", () => {
        const table = new ApacheArrow.Table({
            name: ApacheArrow.vectorFromArray(["a", "b", "a", "c"], new ApacheArrow.Utf8())
        });

        expect(ApacheArrowUtils.getColumnTextValues(table, "name", 2)).toEqual({
            values: [],
            truncated: true
        });
        expect(ApacheArrowUtils.getColumnTextValues(table, "name", 3)).toEqual({
            values: ["a", "b", "c"],
            truncated: false
        });
    });

    it("throws on an unknown column", () => {
        const table = ApacheArrow.tableFromArrays({ a: ["x"] });
        expect(() => ApacheArrowUtils.getColumnTextValues(table, "b")).toThrow();
    });
});

describe("getColumnMinMax with nulls", () => {
    it("skips a null slot of a number column", () => {
        const table = new ApacheArrow.Table({
            value: ApacheArrow.vectorFromArray([5, null, 3], new ApacheArrow.Float64())
        });

        expect(ApacheArrowUtils.getColumnMinMax(table, "value")).toEqual({ min: 3, max: 5 });
    });

    it("reads the range of a Time column", () => {
        const table = new ApacheArrow.Table({
            time: ApacheArrow.vectorFromArray(
                [5000, 1000, null, 3000],
                new ApacheArrow.TimeMillisecond()
            )
        });

        expect(ApacheArrowUtils.getColumnMinMax(table, "time")).toEqual({ min: 1000, max: 5000 });
    });
});

describe("map point table without any coordinate", () => {
    const table = new ApacheArrow.Table({
        lat: ApacheArrow.vectorFromArray([null, null], new ApacheArrow.Float64()),
        lon: ApacheArrow.vectorFromArray([null, null], new ApacheArrow.Float64()),
        temp: ApacheArrow.vectorFromArray([1, 2], new ApacheArrow.Float64())
    });

    it("gives an empty point table", () => {
        const grouped = ApacheArrowUtils.groupByCoordinate(table, "lat", "lon", 3);
        const points = ApacheArrowUtils.addPointGeometryColumn(grouped, "lat", "lon");

        expect(grouped.numRows).toBe(0);
        expect(points.numRows).toBe(0);
        expect(points.schema.fields.map((field) => field.name)).toContain("geometry");
    });
});
