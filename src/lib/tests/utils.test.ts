import { describe, expect, it } from "vitest";
import { firstLine, originOf, slugify, Utils } from "../utils";

describe("Utils.createId", () => {
    it("puts the prefix of the caller before a random UUID", () => {
        expect(Utils.createId("plot")).toMatch(/^plot-[0-9a-f-]{36}$/);
    });

    it("gives a new id on each call", () => {
        expect(Utils.createId("sq")).not.toBe(Utils.createId("sq"));
    });
});

describe("originOf", () => {
    it("gives the origin of an http or https URL", () => {
        expect(originOf(" http://localhost:11434/v1 ")).toBe("http://localhost:11434");
        expect(originOf("https://openrouter.ai/api/v1")).toBe("https://openrouter.ai");
    });

    it("gives null for a non-http URL", () => {
        expect(originOf("file:///etc/passwd")).toBeNull();
        expect(originOf("not a url")).toBeNull();
        expect(originOf("")).toBeNull();
    });
});

describe("firstLine", () => {
    it("gives the first non-empty line, trimmed", () => {
        expect(firstLine("\n  first line\nsecond", 80)).toBe("first line");
    });

    it("cuts the line to the maximum", () => {
        expect(firstLine("x".repeat(100), 80)).toHaveLength(80);
    });

    it("gives an empty text for blank input", () => {
        expect(firstLine(" \n \n", 80)).toBe("");
    });
});

describe("slugify", () => {
    it("keeps lower-case letters, digits and single dashes", () => {
        expect(slugify("Temp in the North Sea!", 40)).toBe("temp-in-the-north-sea");
        expect(slugify("CTD  2024 -- run", 40)).toBe("ctd-2024-run");
    });

    it("gives an empty text when nothing is left", () => {
        expect(slugify("!!!", 40)).toBe("");
    });

    it("never ends a cut on a dash", () => {
        expect(slugify("abcd efgh", 5)).toBe("abcd");
    });
});
