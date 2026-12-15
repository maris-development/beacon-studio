import { describe, expect, it } from "vitest";
import { matchName } from "../tool-support";

describe("matchName", () => {
    it("matchName gives the exact name first", () => {
        expect(matchName(["Temp", "temp"], "temp")).toBe("temp");
    });

    it("matchName gives one case-insensitive match", () => {
        expect(matchName(["Temp"], "TEMP")).toBe("Temp");
    });

    it("matchName gives null for two case-insensitive matches", () => {
        expect(matchName(["Temp", "TEMP"], "temp")).toBeNull();
    });

    it("matchName gives null for no match", () => {
        expect(matchName(["Temp"], "sal")).toBeNull();
    });
});
