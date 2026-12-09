import { describe, expect, it } from "vitest";
import type { PageId } from "@/app-pages";
import { MetadataCache } from "../metadata-cache";
import { systemPrompt } from "../system-prompt";
import type { AssistantPermissions } from "../tool-contract";
import { toolDefinitions } from "../tool-runner";
import { toolsForPage } from "../tools/index";
import { makeBlock, makeBuilder, makeHost, NODE } from "../tools/tests/fixtures";
import { ASSISTANT_FINGERPRINT } from "../version";

const PAGES: (PageId | null)[] = [null, "workbench", "map", "table", "chart"];
const FLAGS: (keyof AssistantPermissions)[] = [
    "descriptions",
    "statistics",
    "rows",
    "sql",
    "ownLanguage",
    "count"
];

// FNV-1a, 32 bits.
function hash(text: string): string {
    let value = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
        value ^= text.charCodeAt(index);
        value = Math.imul(value, 0x01000193) >>> 0;
    }
    return value.toString(16).padStart(8, "0");
}

function allPermissions(): AssistantPermissions[] {
    const result: AssistantPermissions[] = [];
    for (let mask = 0; mask < 1 << FLAGS.length; mask += 1) {
        const permissions = {} as AssistantPermissions;
        FLAGS.forEach((flag, index) => {
            permissions[flag] = (mask & (1 << index)) !== 0;
        });
        result.push(permissions);
    }
    return result;
}

function contract(): string {
    const parts: unknown[] = [];
    for (const page of PAGES) {
        const builder = makeBuilder({ page: () => page });
        for (const permissions of allPermissions()) {
            const host = makeHost();
            const entries = toolsForPage(host, builder, new MetadataCache(host), permissions);
            parts.push(toolDefinitions(entries));
        }
        for (const sqlAllowed of [true, false]) {
            parts.push(
                systemPrompt({
                    appName: "Studio",
                    answerLanguage: null,
                    node: NODE,
                    page,
                    block: makeBlock(),
                    sqlAllowed
                })
            );
        }
    }
    return JSON.stringify(parts);
}

describe("assistant version", () => {
    it("matches the fingerprint of the tools and the system prompt", () => {
        const value = hash(contract());
        expect(
            value,
            `The assistant tools or system prompt changed. Raise ASSISTANT_VERSION in core/version.ts when an old chat cannot follow the change. Then set ASSISTANT_FINGERPRINT to ${value}.`
        ).toBe(ASSISTANT_FINGERPRINT);
    });
});
