import type { Readable } from "svelte/store";
import { isRecord } from "../core/json";
import { createProvider, type Provider } from "../core/provider";
import type { AssistantPermissions } from "../core/tool-contract";
import { persistedNormalized } from "./persisted";
import { getToken } from "./token-vault";

export type PresetId = "ollama" | "lmstudio" | "openrouter" | "custom";

export const PRESET_URLS: Record<PresetId, string> = {
    ollama: "http://localhost:11434/v1",
    lmstudio: "http://127.0.0.1:1234/v1",
    openrouter: "https://openrouter.ai/api/v1",
    custom: ""
};

export const PRESET_IDS = Object.keys(PRESET_URLS) as PresetId[];

export type { AssistantPermissions };

// The order is the order of the checkboxes in the settings.
export const DEFAULT_PERMISSIONS: AssistantPermissions = {
    descriptions: true,
    statistics: false,
    rows: false,
    sql: false,
    count: false,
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

const store = persistedNormalized(STORAGE_KEY, DEFAULT_CONFIG, normalizeConfig);

export const assistantConfig: Readable<AssistantConfig> = store;

export function updateConfig(patch: Partial<AssistantConfig>): void {
    store.update((current) => ({ ...current, ...patch }));
}

/** The origin of an http or https URL, or null for anything else. */
export function originOf(baseUrl: string): string | null {
    try {
        const url = new URL(baseUrl.trim());
        // Other schemes give the origin "null", which would match every such URL.
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return null;
        }
        return url.origin;
    } catch {
        return null;
    }
}

/** The provider for a config, with the token saved for its origin. */
export function providerFromConfig(config: AssistantConfig): Provider {
    const baseUrl = config.baseUrl.trim();
    return createProvider({
        baseUrl,
        model: config.model.trim(),
        token: getToken(baseUrl),
        stream: config.stream
    });
}
