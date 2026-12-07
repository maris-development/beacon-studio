export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
    id: string;
    name: string;
    arguments: string;
}

export interface ChatMessage {
    role: ChatRole;
    content: string;
    toolCalls?: ToolCall[];
    toolCallId?: string;
}

export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export interface AssistantPermissions {
    descriptions: boolean;
    statistics: boolean;
    rows: boolean;
    sql: boolean;
    ownLanguage: boolean;
    count: boolean;
}

export interface ToolOutcome {
    content: string;
    ok: boolean;
}

export interface ProviderConfig {
    baseUrl: string;
    model: string;
    token: string | null;
    stream: boolean;
}

export interface ChatRequest {
    messages: ChatMessage[];
    tools?: ToolDefinition[];
    signal: AbortSignal;
    onText?: (delta: string) => void;
}

export type FinishReason = "stop" | "tool_calls" | "length" | "other";

export interface ChatResult {
    message: ChatMessage;
    finish: FinishReason;
    usage: { prompt: number; completion: number } | null;
}

export type ProviderErrorKind = "network" | "http" | "parse" | "aborted";

/** Error from the provider. The caller passes a message that holds no token. */
export class ProviderError extends Error {
    readonly kind: ProviderErrorKind;
    readonly status: number | null;

    constructor(kind: ProviderErrorKind, message: string, status: number | null = null) {
        super(message);
        this.name = "ProviderError";
        this.kind = kind;
        this.status = status;
    }
}
