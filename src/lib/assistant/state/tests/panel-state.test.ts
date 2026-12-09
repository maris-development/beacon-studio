import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { normalizeWindow } from "../panel-state";

describe("assistantWindow", () => {
    it("gives the default value for corrupt storage", async () => {
        localStorage.setItem("beacon-studio.assistant-window", "{bad");
        vi.resetModules();
        const fresh = await import("../panel-state");
        expect(get(fresh.assistantWindow)).toEqual({ open: false, view: "chat" });
    });
});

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

    it("keeps the history view", () => {
        expect(normalizeWindow({ open: true, view: "history" })).toEqual({
            open: true,
            view: "history"
        });
    });
});
