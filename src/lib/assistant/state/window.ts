import { persisted } from "svelte-local-storage-store";
import type { Writable } from "svelte/store";

export type AssistantView = "chat" | "settings";

export interface AssistantWindowState {
    open: boolean;
    view: AssistantView;
}

const DEFAULT_WINDOW: AssistantWindowState = { open: false, view: "chat" };
const STORAGE_KEY = "beacon-studio.assistant-window";

export function normalizeWindow(raw: unknown): AssistantWindowState {
    const result: AssistantWindowState = { ...DEFAULT_WINDOW };
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return result;
    }
    const record = raw as Record<string, unknown>;
    if (typeof record.open === "boolean") {
        result.open = record.open;
    }
    if (record.view === "chat" || record.view === "settings") {
        result.view = record.view;
    }
    return result;
}

// persisted parses without a guard, so a corrupt value would throw on every read.
function safeParse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

const store = persisted<unknown>(STORAGE_KEY, DEFAULT_WINDOW, {
    serializer: { parse: safeParse, stringify: JSON.stringify }
});

export const assistantWindow: Writable<AssistantWindowState> = {
    set: (value) => store.set(normalizeWindow(value)),
    update: (updater) => store.update((raw) => normalizeWindow(updater(normalizeWindow(raw)))),
    subscribe: (run) => store.subscribe((raw) => run(normalizeWindow(raw)))
};
