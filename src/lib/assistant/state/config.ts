import { persisted } from "svelte-local-storage-store";
import { derived, get, type Readable } from "svelte/store";

export type PresetId = "ollama" | "lmstudio" | "openrouter" | "custom";

export const PRESET_URLS: Record<PresetId, string> = {
    ollama: "http://localhost:11434/v1",
    lmstudio: "http://127.0.0.1:1234/v1",
    openrouter: "https://openrouter.ai/api/v1",
    custom: ""
};

export interface AssistantPermissions {
    descriptions: boolean;
    statistics: boolean;
    rows: boolean;
    sql: boolean;
    ownLanguage: boolean;
}

export const DEFAULT_PERMISSIONS: AssistantPermissions = {
    descriptions: true,
    statistics: false,
    rows: false,
    sql: false,
    ownLanguage: false
};

export interface AssistantConfig {
    preset: PresetId;
    baseUrl: string;
    model: string;
    stream: boolean;
    permissions: AssistantPermissions;
}

export const DEFAULT_CONFIG: AssistantConfig = {
    preset: "ollama",
    baseUrl: PRESET_URLS.ollama,
    model: "",
    stream: true,
    permissions: { ...DEFAULT_PERMISSIONS }
};

const STORAGE_KEY = "beacon-studio.assistant";
const PRESET_IDS = Object.keys(PRESET_URLS) as PresetId[];

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePermissions(raw: unknown): AssistantPermissions {
    const result: AssistantPermissions = { ...DEFAULT_PERMISSIONS };
    if (!isRecord(raw)) {
        return result;
    }
    for (const key of Object.keys(DEFAULT_PERMISSIONS) as (keyof AssistantPermissions)[]) {
        const value = raw[key];
        if (typeof value === "boolean") {
            result[key] = value;
        }
    }
    return result;
}

export function normalizeConfig(raw: unknown): AssistantConfig {
    const config: AssistantConfig = { ...DEFAULT_CONFIG, permissions: { ...DEFAULT_PERMISSIONS } };
    if (!isRecord(raw)) {
        return config;
    }
    if (typeof raw.preset === "string" && PRESET_IDS.includes(raw.preset as PresetId)) {
        config.preset = raw.preset as PresetId;
    }
    if (typeof raw.baseUrl === "string") {
        config.baseUrl = raw.baseUrl;
    }
    if (typeof raw.model === "string") {
        config.model = raw.model;
    }
    if (typeof raw.stream === "boolean") {
        config.stream = raw.stream;
    }
    config.permissions = normalizePermissions(raw.permissions);
    return config;
}

// persisted parses without a guard, so a corrupt value would throw on every read.
function safeParse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

const store = persisted<unknown>(STORAGE_KEY, DEFAULT_CONFIG, {
    serializer: { parse: safeParse, stringify: JSON.stringify }
});

export const assistantConfig: Readable<AssistantConfig> = derived(store, ($raw) =>
    normalizeConfig($raw)
);

export function updateConfig(patch: Partial<AssistantConfig>): void {
    const current = normalizeConfig(get(store));
    const merged = normalizeConfig({ ...current, ...patch });
    store.set(merged);
}
