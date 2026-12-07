import { describe, expect, it } from "vitest";
import { compileDraft, type QueryDraft } from "@/query/draft";
import type { ColumnInfo } from "../table-schema";
import {
    columnKind,
    describeFilter,
    withBox,
    withColumnFilters,
    withColumns,
    withTable,
    withTimeRange
} from "../draft-edits";

function column(name: string, dataType: unknown): ColumnInfo {
    return { name, type: "x", dataType, nullable: true, description: null };
}

const NUMBER = column("temp", "Float64");
const TEXT = column("name", "Utf8");
const DICT = column("flag", { Dictionary: ["Int32", "Utf8"] });
const STAMP = column("time", { Timestamp: ["Millisecond", null] });
const DAY = column("datum", "Date32");
const FLAG = column("ok", "Boolean");

function draft(): QueryDraft {
    return { tableName: "t", selectedFields: [], outputFormat: "csv" };
}

function ok(result: ReturnType<typeof withColumnFilters>): QueryDraft {
    if ("error" in result) {
        throw new Error(result.error);
    }
    return result.draft;
}

function errorOf(result: ReturnType<typeof withColumnFilters>): string {
    if (!("error" in result)) {
        throw new Error("expected an error");
    }
    return result.error;
}

const NO_VALUES = { value: null, min: null, max: null };

describe("draft edits", () => {
    it("reads the column kind", () => {
        expect(columnKind("Float64")).toBe("numeric");
        expect(columnKind("Utf8")).toBe("string");
        expect(columnKind({ Dictionary: ["Int32", "Utf8"] })).toBe("dictionary");
        expect(columnKind({ Timestamp: ["Millisecond", null] })).toBe("timestamp");
        expect(columnKind("Date32")).toBe("date");
        expect(columnKind("Boolean")).toBe("other");
    });

    it("clears columns and area on a new table", () => {
        const start: QueryDraft = {
            tableName: "a",
            outputFormat: "parquet",
            selectedFields: [{ name: "x", type: "Float64", selected_filters: [] }],
            spatialFilter: { mode: "box", ring: [] }
        };
        expect(withTable(start, "b")).toEqual({
            tableName: "b",
            outputFormat: "parquet",
            selectedFields: [],
            spatialFilter: null
        });
    });

    it("keeps the filters of kept columns", () => {
        const filtered = ok(
            withColumnFilters(withColumns(draft(), [NUMBER]), NUMBER, [
                { op: "gt", ...NO_VALUES, value: 1 }
            ])
        );
        const next = withColumns(filtered, [TEXT, NUMBER]);
        expect(next.selectedFields.map((field) => field.name)).toEqual(["name", "temp"]);
        expect(next.selectedFields[0].selected_filters).toEqual([]);
        expect(next.selectedFields[1].selected_filters).toHaveLength(1);
    });

    it("maps gte on a number column", () => {
        const result = ok(
            withColumnFilters(draft(), NUMBER, [{ op: "gte", ...NO_VALUES, value: 5 }])
        );
        expect(result.selectedFields[0].selected_filters).toEqual([
            {
                label: "filter.op.greaterThanOrEquals",
                filter_value: { type: "greater_than_or_equals_numeric", value: 5 }
            }
        ]);
    });

    it("refuses gt on a dictionary column", () => {
        const message = errorOf(
            withColumnFilters(draft(), DICT, [{ op: "gt", ...NO_VALUES, value: "a" }])
        );
        expect(message).toContain("flag");
    });

    it("refuses a text value on a number column", () => {
        const message = errorOf(
            withColumnFilters(draft(), NUMBER, [{ op: "eq", ...NO_VALUES, value: "warm" }])
        );
        expect(message).toContain("temp");
        expect(message).toContain("warm");
    });

    it("needs min and max for between", () => {
        const message = errorOf(
            withColumnFilters(draft(), NUMBER, [{ op: "between", ...NO_VALUES, min: 1 }])
        );
        expect(message).toContain("temp");
    });

    it("adds a missing column with its filter", () => {
        const result = ok(
            withColumnFilters(draft(), TEXT, [{ op: "eq", ...NO_VALUES, value: "abc" }])
        );
        expect(result.selectedFields).toEqual([
            {
                name: "name",
                type: "Utf8",
                selected_filters: [
                    {
                        label: "filter.op.equals",
                        filter_value: { type: "equals_string", value: "abc" }
                    }
                ]
            }
        ]);
    });

    it("sets a time range", () => {
        const result = ok(
            withTimeRange(draft(), STAMP, "2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z")
        );
        expect(result.selectedFields[0].selected_filters[0].filter_value).toEqual({
            type: "range_timestamp",
            min: "2020-01-01T00:00:00Z",
            max: "2020-02-01T00:00:00Z"
        });
        const only = ok(withTimeRange(draft(), STAMP, "2020-01-01T00:00:00Z", null));
        expect(only.selectedFields[0].selected_filters[0].filter_value.type).toBe(
            "greater_than_or_equals_timestamp"
        );
    });

    it("reads a time with no zone as UTC", () => {
        const result = ok(withTimeRange(draft(), STAMP, "2020-01-31T12:00:00", "2020-02-01"));
        expect(result.selectedFields[0].selected_filters[0].filter_value).toEqual({
            type: "range_timestamp",
            min: "2020-01-31T12:00:00Z",
            max: "2020-02-01T00:00:00Z"
        });
        const offset = ok(withTimeRange(draft(), STAMP, "2020-01-31T12:00:00+01:00", null));
        expect(offset.selectedFields[0].selected_filters[0].filter_value).toEqual({
            type: "greater_than_or_equals_timestamp",
            value: "2020-01-31T11:00:00Z"
        });
    });

    it("keeps non-zero milliseconds", () => {
        const result = ok(withTimeRange(draft(), STAMP, "2020-01-31T12:00:00.250Z", null));
        expect(result.selectedFields[0].selected_filters[0].filter_value).toEqual({
            type: "greater_than_or_equals_timestamp",
            value: "2020-01-31T12:00:00.250Z"
        });
    });

    it("refuses west equal to east", () => {
        const pair = { latitude: "lat", longitude: "lon" };
        const message = errorOf(withBox(draft(), { west: 5, south: 0, east: 5, north: 10 }, pair));
        expect(message).toContain("West 5");
        expect(message).toContain("east 5");
    });

    it("cuts a date column to the day", () => {
        const result = ok(withTimeRange(draft(), DAY, "2020-01-31T12:00:00Z", null));
        expect(result.selectedFields[0].selected_filters[0].filter_value).toEqual({
            type: "greater_than_or_equals_timestamp",
            value: "2020-01-31"
        });
    });

    it("keeps other filters on a time range", () => {
        const first = ok(
            withColumnFilters(draft(), STAMP, [
                { op: "is_not_null", ...NO_VALUES },
                { op: "gt", ...NO_VALUES, value: "2000-01-01T00:00:00Z" }
            ])
        );
        const next = ok(withTimeRange(first, STAMP, null, "2020-02-01T00:00:00Z"));
        const types = next.selectedFields[0].selected_filters.map(
            (filter) => filter.filter_value.type
        );
        expect(types).toEqual(["is_not_null", "less_than_or_equals_timestamp"]);
    });

    it("needs a temporal column for a time range", () => {
        const message = errorOf(withTimeRange(draft(), NUMBER, "2020-01-01", null));
        expect(message).toContain("temp");
    });

    it("needs a coordinate pair", () => {
        const message = errorOf(withBox(draft(), { west: 0, south: 0, east: 1, north: 1 }, null));
        expect(message).toBe("Select a latitude and a longitude column first.");
    });

    it("builds a box ring", () => {
        const pair = { latitude: "lat", longitude: "lon" };
        const result = ok(withBox(draft(), { west: 1, south: 2, east: 3, north: 4 }, pair));
        expect(result.spatialFilter?.mode).toBe("box");
        expect(result.spatialFilter?.ring).toEqual([
            [1, 2],
            [3, 2],
            [3, 4],
            [1, 4],
            [1, 2]
        ]);
    });

    it("crosses the antimeridian", () => {
        const pair = { latitude: "lat", longitude: "lon" };
        const result = ok(withBox(draft(), { west: 170, south: 0, east: -170, north: 10 }, pair));
        const longitudes = new Set(result.spatialFilter?.ring.map(([lon]) => lon));
        expect([...longitudes].sort()).toEqual([170, 190]);
    });

    it("refuses south above north", () => {
        const pair = { latitude: "lat", longitude: "lon" };
        const message = errorOf(withBox(draft(), { west: 0, south: 10, east: 5, north: 5 }, pair));
        expect(message).toContain("10");
    });

    it("compiles like a builder draft", () => {
        const built = ok(
            withColumnFilters(withColumns(draft(), [NUMBER]), NUMBER, [
                { op: "between", value: null, min: 1, max: 9 }
            ])
        );
        const byHand: QueryDraft = {
            tableName: "t",
            outputFormat: "csv",
            selectedFields: [
                {
                    name: "temp",
                    type: "Float64",
                    selected_filters: [
                        {
                            label: "filter.op.between",
                            filter_value: { type: "range_numeric", min: 1, max: 9 }
                        }
                    ]
                }
            ]
        };
        expect(compileDraft(built)).toEqual(compileDraft(byHand));
        expect(compileDraft(built)).not.toBeNull();
    });

    it("describes a filter as an input", () => {
        expect(describeFilter({ type: "range_numeric", min: 1, max: 2 })).toEqual({
            op: "between",
            value: null,
            min: 1,
            max: 2
        });
        expect(describeFilter({ type: "not_equals_string", value: "a" })).toEqual({
            op: "neq",
            value: "a",
            min: null,
            max: null
        });
        expect(describeFilter({ type: "is_null" })).toEqual({ op: "is_null", ...NO_VALUES });
    });

    it("keeps a boolean column for null checks only", () => {
        const result = ok(withColumnFilters(draft(), FLAG, [{ op: "is_null", ...NO_VALUES }]));
        expect(result.selectedFields[0].selected_filters[0].filter_value).toEqual({
            type: "is_null"
        });
        expect(
            errorOf(withColumnFilters(draft(), FLAG, [{ op: "eq", ...NO_VALUES, value: 1 }]))
        ).toContain("ok");
    });
});
