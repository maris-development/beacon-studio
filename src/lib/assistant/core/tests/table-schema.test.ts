import { describe, expect, it } from "vitest";
import { parseTableSchema } from "../table-schema";

describe("parseTableSchema", () => {
    it("reads columns with type and comment", () => {
        const raw = {
            fields: [
                {
                    name: "TEMP",
                    data_type: "Float64",
                    nullable: true,
                    metadata: { comment: "Sea temperature" }
                },
                {
                    name: "TIME",
                    data_type: { Timestamp: ["Millisecond", null] },
                    nullable: false,
                    metadata: {}
                }
            ],
            metadata: {}
        };
        expect(parseTableSchema(raw)).toEqual({
            description: null,
            columns: [
                {
                    name: "TEMP",
                    type: "Float64",
                    dataType: "Float64",
                    nullable: true,
                    description: "Sea temperature"
                },
                {
                    name: "TIME",
                    type: "Timestamp(Millisecond)",
                    dataType: { Timestamp: ["Millisecond", null] },
                    nullable: false,
                    description: null
                }
            ]
        });
    });

    it("falls back to the description key", () => {
        const raw = {
            fields: [
                { name: "a", data_type: "Utf8", nullable: true, metadata: { description: "D" } }
            ]
        };
        expect(parseTableSchema(raw).columns[0].description).toBe("D");
    });

    it("reads the table comment", () => {
        expect(
            parseTableSchema({ fields: [], metadata: { comment: "World Ocean Database" } })
                .description
        ).toBe("World Ocean Database");
    });

    it("gives an empty schema for bad input", () => {
        const empty = { description: null, columns: [] };
        expect(parseTableSchema(null)).toEqual(empty);
        expect(parseTableSchema("x")).toEqual(empty);
        expect(parseTableSchema({ fields: "x" })).toEqual(empty);
        expect(parseTableSchema({ fields: [null, { data_type: "Utf8" }] })).toEqual(empty);
    });
});
