import { describe, expect, it } from "vitest";
import { normalizeWindow } from "../window";

describe("normalizeWindow", () => {
    it("returns closed chat view for garbage input", () => {
        const closed = { open: false, view: "chat" };
        expect(normalizeWindow(null)).toEqual(closed);
        expect(normalizeWindow("x")).toEqual(closed);
        expect(normalizeWindow([])).toEqual(closed);
        expect(normalizeWindow({ open: "yes", view: "nope" })).toEqual(closed);
    });

    it("keeps open and view", () => {
        expect(normalizeWindow({ open: true, view: "settings", junk: 1 })).toEqual({
            open: true,
            view: "settings"
        });
    });
});
