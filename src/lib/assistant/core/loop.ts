import type { ChatMessage, ChatResult, ToolCall, ToolDefinition, ToolOutcome } from "./types";

export type LoopEvent =
    | { type: "text"; delta: string }
    | { type: "toolStart"; call: ToolCall }
    | { type: "toolEnd"; id: string; outcome: ToolOutcome };

export type LoopEnd = "done" | "modelLimit" | "toolLimit" | "repeatedErrors" | "toolCallInText";

export interface LoopDeps {
    tools: ToolDefinition[];
    callModel(
        messages: ChatMessage[],
        onText: (delta: string) => void,
        options: { tools: boolean }
    ): Promise<ChatResult>;
    runTool(call: ToolCall): Promise<ToolOutcome>;
    callId(): string;
    onEvent(event: LoopEvent): void;
}

export const LOOP_LIMITS = { modelCalls: 16, toolCalls: 32, sameToolErrors: 3 };

const NOT_RUN = JSON.stringify({ error: "Not run: the step limit is reached." });

export const FINAL_NOTE =
    "The step limit is reached. Answer now with the data that you have, and say what is missing. Do not call a tool.";

function stripFence(text: string): string {
    const match = /^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/.exec(text);
    if (match) {
        return match[1].trim();
    }
    return text;
}

/** True when a reply holds a tool call as text instead of a real tool call. */
export function looksLikeToolCallText(text: string, toolNames: string[]): boolean {
    if (text.includes("<tool_call>")) {
        return true;
    }
    const body = stripFence(text.trim());
    if (!body.startsWith("{")) {
        return false;
    }
    try {
        const value: unknown = JSON.parse(body);
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return false;
        }
        const name = (value as Record<string, unknown>).name;
        return typeof name === "string" && toolNames.includes(name);
    } catch {
        return false;
    }
}

/** Run model calls and tool calls until the model answers, or a limit stops the loop. */
export async function runLoop(
    messages: ChatMessage[],
    deps: LoopDeps,
    limits: typeof LOOP_LIMITS = LOOP_LIMITS
): Promise<{ added: ChatMessage[]; end: LoopEnd }> {
    const added: ChatMessage[] = [];
    const toolNames = deps.tools.map((tool) => tool.name);
    let modelCalls = 0;
    let toolCalls = 0;
    let errorTool: string | null = null;
    let errorCount = 0;

    while (true) {
        if (modelCalls >= limits.modelCalls) {
            await finalAnswer(messages, added, deps);
            return { added, end: "modelLimit" };
        }
        modelCalls += 1;
        const result = await deps.callModel(
            [...messages, ...added],
            (delta) => deps.onEvent({ type: "text", delta }),
            { tools: true }
        );
        // A provider id can be empty or repeat, so each call gets an id that is unique in the chat.
        const calls = (result.message.toolCalls ?? []).map((item) => ({
            ...item,
            id: deps.callId()
        }));
        const assistant: ChatMessage = { role: "assistant", content: result.message.content };
        if (calls.length > 0) {
            assistant.toolCalls = calls;
        }
        added.push(assistant);

        if (calls.length === 0) {
            if (looksLikeToolCallText(result.message.content, toolNames)) {
                return { added, end: "toolCallInText" };
            }
            return { added, end: "done" };
        }

        for (let index = 0; index < calls.length; index += 1) {
            const call = calls[index];
            if (toolCalls >= limits.toolCalls) {
                answerUnrun(added, calls.slice(index));
                await finalAnswer(messages, added, deps);
                return { added, end: "toolLimit" };
            }
            toolCalls += 1;
            deps.onEvent({ type: "toolStart", call });
            const outcome = await deps.runTool(call);
            deps.onEvent({ type: "toolEnd", id: call.id, outcome });
            added.push({ role: "tool", content: outcome.content, toolCallId: call.id });

            if (outcome.ok) {
                errorTool = null;
                errorCount = 0;
            } else if (errorTool === call.name) {
                errorCount += 1;
            } else {
                errorTool = call.name;
                errorCount = 1;
            }
            if (errorCount >= limits.sameToolErrors) {
                answerUnrun(added, calls.slice(index + 1));
                await finalAnswer(messages, added, deps);
                return { added, end: "repeatedErrors" };
            }
        }
    }
}

// A user note, because some chat templates refuse a late system message. The transcript never holds it.
async function finalAnswer(
    messages: ChatMessage[],
    added: ChatMessage[],
    deps: LoopDeps
): Promise<void> {
    const result = await deps.callModel(
        [...messages, ...added, { role: "user", content: FINAL_NOTE }],
        (delta) => deps.onEvent({ type: "text", delta }),
        { tools: false }
    );
    if (result.message.content.trim() !== "") {
        added.push({ role: "assistant", content: result.message.content });
    }
}

// Every tool call needs a tool message, or the next request has an invalid transcript.
function answerUnrun(added: ChatMessage[], calls: ToolCall[]): void {
    for (const call of calls) {
        added.push({ role: "tool", content: NOT_RUN, toolCallId: call.id });
    }
}
