import type { ToolCall, ToolDefinition, ToolOutcome } from "./chat-protocol";
import { ToolError, type ToolContext, type ToolEntry } from "./tool-contract";
import { validateArgs, type ValidateResult } from "./validate";

const MAX_ERROR_LENGTH = 300;

export function toolDefinitions(entries: ToolEntry[]): ToolDefinition[] {
    return entries.map((entry) => ({
        name: entry.name,
        description: entry.description,
        parameters: entry.parameters
    }));
}

function errorOutcome(error: string): ToolOutcome {
    return { ok: false, content: JSON.stringify({ error: error.slice(0, MAX_ERROR_LENGTH) }) };
}

export function parseArguments(text: string): ValidateResult {
    if (text.trim() === "") {
        return { ok: true, value: {} };
    }
    try {
        return { ok: true, value: JSON.parse(text) };
    } catch (error) {
        let detail = "unknown error";
        if (error instanceof Error) {
            detail = error.message;
        }
        return { ok: false, error: `The arguments are not valid JSON: ${detail}` };
    }
}

/** Run one tool call. Every failure becomes an error outcome for the model. */
export async function runTool(
    entries: ToolEntry[],
    call: ToolCall,
    ctx: ToolContext
): Promise<ToolOutcome> {
    const entry = entries.find((item) => item.name === call.name);
    if (!entry) {
        return errorOutcome(`Unknown tool "${call.name}".`);
    }
    const parsed = parseArguments(call.arguments);
    // The project has no strict mode, so "in" narrows the result, not "ok".
    if ("error" in parsed) {
        return errorOutcome(parsed.error);
    }
    const checked = validateArgs(entry.parameters, parsed.value);
    if ("error" in checked) {
        return errorOutcome(checked.error);
    }
    try {
        const result = await entry.run(checked.value as Record<string, unknown>, ctx);
        return { ok: true, content: JSON.stringify(result) };
    } catch (error) {
        if (error instanceof ToolError) {
            return errorOutcome(error.message);
        }
        if (error instanceof Error) {
            return errorOutcome(`The tool failed. ${error.message}`);
        }
        return errorOutcome("The tool failed.");
    }
}
