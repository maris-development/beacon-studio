import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    DEFAULT_SETTINGS,
    SETTING_DEFINITIONS,
    THEME_SETTINGS,
    getSettings,
    setSetting
} from "../settings";

describe("assistantEnabled setting", () => {
    afterEach(() => {
        vi.doUnmock("@/build-info");
        vi.resetModules();
    });

    async function visibleGroups(assistantFlag: boolean): Promise<string[]> {
        vi.resetModules();
        vi.doMock("@/build-info", async () => ({
            ...(await vi.importActual<typeof import("@/build-info")>("@/build-info")),
            ASSISTANT_BUILD_ENABLED: assistantFlag
        }));
        const module = await import("../settings");
        return module.VISIBLE_SETTING_DEFINITIONS.map((d) => d.group);
    }

    it("defaults to true", () => {
        expect(DEFAULT_SETTINGS.assistantEnabled).toBe(true);
    });

    it("hides the experimental group without the assistant build flag", async () => {
        expect((await visibleGroups(false)).includes("experimental")).toBe(false);
    });

    it("shows the experimental group with the assistant build flag", async () => {
        expect((await visibleGroups(true)).includes("experimental")).toBe(true);
    });
});

describe("adminFeatures setting", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("is on by default", () => {
        expect(getSettings().adminFeatures).toBe(true);
    });

    it("stores a new value", () => {
        setSetting("adminFeatures", false);
        expect(getSettings().adminFeatures).toBe(false);
        setSetting("adminFeatures", true);
    });

    it("has a definition in the System group", () => {
        const definition = SETTING_DEFINITIONS.find((d) => d.key === "adminFeatures");
        expect(definition).toMatchObject({
            group: "system",
            type: "boolean"
        });
    });
});

describe("theme setting", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("follows the system by default", () => {
        expect(getSettings().theme).toBe("system");
    });

    it("has a select definition in the General group with every theme", () => {
        const definition = SETTING_DEFINITIONS.find((d) => d.key === "theme");
        expect(definition).toMatchObject({ group: "general", type: "select" });
        if (definition?.type !== "select") return;
        expect(definition.options.map((option) => option.value)).toEqual([...THEME_SETTINGS]);
    });
});
