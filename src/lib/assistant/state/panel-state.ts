import { persistedNormalized } from "./persisted";

export type AssistantView = "chat" | "settings" | "history";

const VIEWS: readonly AssistantView[] = ["chat", "settings", "history"];

export interface AssistantWindowState {
    open: boolean;
    view: AssistantView;
    // The connection help opens by itself on the first open only.
    helpSeen: boolean;
}

const DEFAULT_WINDOW: AssistantWindowState = { open: false, view: "chat", helpSeen: false };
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
    const view = VIEWS.find((item) => item === record.view);
    if (view) {
        result.view = view;
    }
    if (typeof record.helpSeen === "boolean") {
        result.helpSeen = record.helpSeen;
    }
    return result;
}

export const assistantWindow = persistedNormalized(STORAGE_KEY, DEFAULT_WINDOW, normalizeWindow);
