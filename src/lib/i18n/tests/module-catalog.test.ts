import { afterEach, describe, expect, it } from "vitest";
import { BRAND } from "@/brand";
import { registerModuleCatalog, setLanguage, translate } from "@/i18n";

describe("registerModuleCatalog", () => {
    afterEach(() => {
        setLanguage("en");
    });

    it("translates a module key with the app name", () => {
        const mod = registerModuleCatalog("testmod", { en: { hello: "Hi {app}" } });

        expect(mod.translate("hello")).toBe(`Hi ${BRAND.name}`);
    });

    it("follows the active locale", () => {
        const mod = registerModuleCatalog("testmod2", {
            en: { hi: "Hi" },
            nl: { hi: "Hoi" }
        });

        setLanguage("nl");

        expect(mod.translate("hi")).toBe("Hoi");
    });

    it("falls back to English for a missing locale key", () => {
        const mod = registerModuleCatalog("testmod3", {
            en: { hi: "Hi", bye: "Bye" },
            nl: { hi: "Hoi" }
        });

        setLanguage("nl");

        expect(mod.translate("bye")).toBe("Bye");
    });

    it("rejects a prefix that a Studio key uses", () => {
        const before = translate("settings.resetAll");

        expect(() => registerModuleCatalog("settings", { en: { x: "y" } })).toThrow(Error);
        expect(() => registerModuleCatalog("", { en: { x: "y" } })).toThrow(Error);
        expect(translate("settings.resetAll")).toBe(before);
    });

    it("skips a locale with no catalog", () => {
        const mod = registerModuleCatalog("testmod5", { en: { hi: "Hi" }, nl: undefined });

        setLanguage("nl");

        expect(mod.translate("hi")).toBe("Hi");
    });

    it("does not change Studio keys", () => {
        const before = translate("settings.resetAll");

        registerModuleCatalog("testmod4", { en: { hi: "Hi" } });

        expect(translate("settings.resetAll")).toBe(before);
    });
});
