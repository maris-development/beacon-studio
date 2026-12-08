import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { DEFAULT_CONFIG, DEFAULT_PERMISSIONS, normalizeConfig, originOf } from "../provider-config";

describe("normalizeConfig", () => {
    it("returns defaults for garbage input", () => {
        expect(normalizeConfig(null)).toEqual(DEFAULT_CONFIG);
        expect(normalizeConfig("x")).toEqual(DEFAULT_CONFIG);
        expect(normalizeConfig(42)).toEqual(DEFAULT_CONFIG);
        expect(normalizeConfig([])).toEqual(DEFAULT_CONFIG);
    });

    it("keeps valid fields and drops unknown ones", () => {
        const result = normalizeConfig({
            preset: "custom",
            baseUrl: " http://x/v1 ",
            model: "m",
            stream: false,
            permissions: { rows: true, sql: "yes", extra: true },
            junk: 1
        });
        expect(result).toEqual({
            preset: "custom",
            baseUrl: " http://x/v1 ",
            model: "m",
            stream: false,
            permissions: { ...DEFAULT_PERMISSIONS, rows: true }
        });
        expect(result).not.toHaveProperty("junk");
        expect(result.permissions).not.toHaveProperty("extra");
    });

    it("fills missing permissions with defaults", () => {
        const result = normalizeConfig({ preset: "lmstudio", permissions: { statistics: true } });
        expect(result.preset).toBe("lmstudio");
        expect(result.permissions).toEqual({ ...DEFAULT_PERMISSIONS, statistics: true });
        expect(normalizeConfig({ preset: "nope" }).preset).toBe(DEFAULT_CONFIG.preset);
    });

    it("keeps count off by default", () => {
        expect(DEFAULT_PERMISSIONS.count).toBe(false);
        expect(normalizeConfig({}).permissions.count).toBe(false);
        expect(normalizeConfig({ permissions: { count: "yes" } }).permissions.count).toBe(false);
    });

    it("reads a stored count permission", () => {
        expect(normalizeConfig({ permissions: { count: true } }).permissions).toEqual({
            ...DEFAULT_PERMISSIONS,
            count: true
        });
    });
});

describe("assistantConfig", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it("falls back to defaults for corrupt storage", async () => {
        localStorage.setItem("beacon-studio.assistant", "{bad");
        const mod = await import("../provider-config");
        expect(get(mod.assistantConfig)).toEqual(DEFAULT_CONFIG);
        mod.updateConfig({ model: "m" });
        expect(get(mod.assistantConfig)).toEqual({ ...DEFAULT_CONFIG, model: "m" });
    });

    it("yields a normalized value and merges a patch", async () => {
        localStorage.setItem(
            "beacon-studio.assistant",
            JSON.stringify({ model: 5, stream: false })
        );
        const mod = await import("../provider-config");
        expect(get(mod.assistantConfig)).toEqual({ ...DEFAULT_CONFIG, stream: false });
        mod.updateConfig({ model: "m", permissions: { ...DEFAULT_PERMISSIONS, sql: true } });
        expect(get(mod.assistantConfig)).toEqual({
            ...DEFAULT_CONFIG,
            stream: false,
            model: "m",
            permissions: { ...DEFAULT_PERMISSIONS, sql: true }
        });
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
