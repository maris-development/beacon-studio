import { describe, expect, it } from "vitest";
import { originOf, Utils } from "../utils";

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
