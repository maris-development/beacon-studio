import { describe, expect, it } from "vitest";
import { answerLanguageOf, systemPrompt } from "../system-prompt";

describe("systemPrompt", () => {
    it("answers in English by default", () => {
        const text = systemPrompt({ appName: "Beacon Studio", answerLanguage: null });
        expect(text).toContain("You are the assistant of Beacon Studio,");
        expect(text).toContain("Answer in English.");
    });

    it("answers in Dutch when ownLanguage is on and the locale is nl", () => {
        const language = answerLanguageOf(true, "nl");
        expect(language).toBe("Dutch");
        expect(systemPrompt({ appName: "X", answerLanguage: language })).toContain(
            "Answer in Dutch."
        );
    });

    it("answers in English when the locale is en, also with ownLanguage on", () => {
        expect(answerLanguageOf(true, "en")).toBeNull();
        expect(answerLanguageOf(false, "nl")).toBeNull();
    });
});
