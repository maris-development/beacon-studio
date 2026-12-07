import { afterEach, describe, expect, it } from "vitest";
import { getActivePage, setActivePage } from "../active-page.svelte";

describe("active page", () => {
    const clears: Array<() => void> = [];

    afterEach(() => {
        for (const clear of clears.splice(0)) clear();
    });

    function set(page: "workbench" | "map") {
        const clear = setActivePage({ page, workspace: {} });
        clears.push(clear);
        return clear;
    }

    it("starts empty", () => {
        expect(getActivePage()).toBeNull();
    });

    it("set gives the entry", () => {
        set("workbench");
        expect(getActivePage()?.page).toBe("workbench");
    });

    it("clear empties it", () => {
        const clear = set("workbench");
        clear();
        expect(getActivePage()).toBeNull();
    });

    it("clear keeps a newer page", () => {
        const clearA = set("workbench");
        set("map");
        clearA();
        expect(getActivePage()?.page).toBe("map");
    });
});
