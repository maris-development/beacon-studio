import { describe, expect, it } from "vitest";
import { answerLanguageOf, systemPrompt } from "../system-prompt";
import { makeBlock } from "../tools/tests/fixtures";

const NODE = { name: "IHM", url: "https://ihm.test" };

function promptFor(options: Partial<Parameters<typeof systemPrompt>[0]> = {}): string {
    return systemPrompt({
        appName: "X",
        answerLanguage: null,
        node: NODE,
        page: null,
        block: null,
        sqlAllowed: true,
        ...options
    });
}

describe("systemPrompt", () => {
    it("picks the answer language", () => {
        expect(answerLanguageOf(true, "nl")).toBe("Dutch");
        expect(answerLanguageOf(true, "en")).toBeNull();
        expect(answerLanguageOf(false, "nl")).toBeNull();
        expect(promptFor({ answerLanguage: "Dutch" })).toContain("Dutch");
    });

    it("names the node, or says that there is none", () => {
        expect(promptFor()).toContain("https://ihm.test");
        expect(promptFor({ node: null })).toContain("No Beacon node");
    });

    it("names the table of the active query", () => {
        const draft = { tableName: "argo", selectedFields: [], outputFormat: "" };
        const block = makeBlock({ name: "Q2", draft });
        expect(promptFor({ block })).toContain("argo");
        expect(promptFor({ block: makeBlock({ mode: "sql" }) })).toContain("SQL block");
    });

    it("names the SQL setting when writing SQL is off", () => {
        expect(promptFor({ page: "chart" })).toContain("set_sql");
        expect(promptFor({ page: "chart", sqlAllowed: false })).toContain("assistant settings");
    });

    it("gives the builder tools only on the workbench", () => {
        expect(promptFor({ page: "workbench" })).toContain("builder tools");
        expect(promptFor({ page: "map" })).not.toContain("builder tools");
        expect(promptFor()).not.toContain("show_view");
    });
});
