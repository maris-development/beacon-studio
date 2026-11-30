import { describe, expect, it } from "vitest";
import { validateArgs, type JsonSchema } from "../validate";

const LIST_TABLES: JsonSchema = {
    type: "object",
    properties: {
        search: { type: ["string", "null"] },
        offset: { type: ["integer", "null"], minimum: 0 }
    },
    required: ["search", "offset"],
    additionalProperties: false
};

const DESCRIBE: JsonSchema = {
    type: "object",
    properties: {
        table_name: { type: "string", minLength: 1 },
        columns: { type: "array", items: { type: "string" }, maxItems: 3 },
        unit: { type: "string", enum: ["km", "m"] },
        limit: { type: "integer", minimum: 1, maximum: 50 }
    },
    required: ["table_name"],
    additionalProperties: false
};

describe("validateArgs", () => {
    it("accepts a valid object", () => {
        const input = { search: "sea", offset: 50 };
        const result = validateArgs(LIST_TABLES, input);
        expect(result).toEqual({ ok: true, value: { search: "sea", offset: 50 } });
        if (result.ok) {
            expect(result.value).not.toBe(input);
        }
    });

    it("fills a missing nullable key with null", () => {
        const input = {};
        expect(validateArgs(LIST_TABLES, input)).toEqual({
            ok: true,
            value: { search: null, offset: null }
        });
        expect(input).toEqual({});
    });

    it("rejects a missing required key that is not nullable", () => {
        expect(validateArgs(DESCRIBE, {})).toEqual({ ok: false, error: "table_name: is required" });
    });

    it("rejects an unknown key", () => {
        const result = validateArgs(LIST_TABLES, { search: null, offset: null, extra: 1 });
        expect(result).toEqual({ ok: false, error: "extra: unknown key" });
    });

    it("rejects a float for integer", () => {
        expect(validateArgs(LIST_TABLES, { search: null, offset: 1.5 })).toEqual({
            ok: false,
            error: "offset: must be an integer or null"
        });
    });

    it("checks minimum and maximum", () => {
        expect(validateArgs(LIST_TABLES, { search: null, offset: -1 })).toEqual({
            ok: false,
            error: "offset: must be at least 0"
        });
        expect(validateArgs(DESCRIBE, { table_name: "t", limit: 51 })).toEqual({
            ok: false,
            error: "limit: must be at most 50"
        });
    });

    it("checks enum", () => {
        const result = validateArgs(DESCRIBE, { table_name: "t", unit: "mi" });
        expect(result).toEqual({ ok: false, error: 'unit: must be one of "km", "m"' });
    });

    it("checks array items with the item path", () => {
        expect(validateArgs(DESCRIBE, { table_name: "t", columns: ["a", 2] })).toEqual({
            ok: false,
            error: "columns[1]: must be a string"
        });
        expect(validateArgs(DESCRIBE, { table_name: "t", columns: ["a", "b", "c", "d"] })).toEqual({
            ok: false,
            error: "columns: must have at most 3 items"
        });
    });

    it("checks string length", () => {
        expect(validateArgs(DESCRIBE, { table_name: "" })).toEqual({
            ok: false,
            error: "table_name: must have at least 1 characters"
        });
    });

    it("rejects a non-object root", () => {
        expect(validateArgs(LIST_TABLES, [])).toEqual({
            ok: false,
            error: "arguments: must be an object"
        });
        expect(validateArgs(LIST_TABLES, "x")).toEqual({
            ok: false,
            error: "arguments: must be an object"
        });
    });
});
