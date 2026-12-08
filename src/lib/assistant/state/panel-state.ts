import { persistedNormalized } from "./persisted";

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

export const assistantWindow = persistedNormalized(STORAGE_KEY, DEFAULT_WINDOW, normalizeWindow);
