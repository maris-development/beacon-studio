import type { ViewId } from "./host-api";
import type { AssistantPermissions, ToolCall, ToolDefinition, ToolOutcome } from "./types";
import { validateArgs, type JsonSchema } from "./validate";

export const DENIED_ERROR = "The user did not approve.";

export interface ApprovalRequest {
    kind: "preview" | "columnValues" | "view";
    // Set for kind "view".
    view?: ViewId;
    node: string;
    // The SQL text, one entry for each request that will run.
    statements: string[];
    json: string | null;
}

export interface ToolContext {
    permissions: AssistantPermissions;
    signal: AbortSignal;
    approve(request: ApprovalRequest): Promise<boolean>;
}

export interface ToolEntry {
    name: string;
    description: string;
    parameters: JsonSchema;
    readOnly: boolean;
    run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/** Error with a message for the model. */
export class ToolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ToolError";
    }
}

const MAX_ERROR_LENGTH = 300;

export function toolDefinitions(entries: ToolEntry[]): ToolDefinition[] {
    return entries.map((entry) => ({
        name: entry.name,
        description: entry.description,
        parameters: entry.parameters
    }));
}

function failure(error: string): ToolOutcome {
    return { ok: false, content: JSON.stringify({ error: error.slice(0, MAX_ERROR_LENGTH) }) };
}

function parseArguments(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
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
export async function runToolCall(
    entries: ToolEntry[],
    call: ToolCall,
    ctx: ToolContext
): Promise<ToolOutcome> {
    const entry = entries.find((item) => item.name === call.name);
    if (!entry) {
        return failure(`Unknown tool "${call.name}".`);
    }
    const parsed = parseArguments(call.arguments);
    // The project has no strict mode, so "in" narrows the result, not "ok".
    if ("error" in parsed) {
        return failure(parsed.error);
    }
    const checked = validateArgs(entry.parameters, parsed.value);
    if ("error" in checked) {
        return failure(checked.error);
    }
    try {
        const result = await entry.run(checked.value as Record<string, unknown>, ctx);
        return { ok: true, content: JSON.stringify(result) };
    } catch (error) {
        if (error instanceof ToolError) {
            return failure(error.message);
        }
        if (error instanceof Error) {
            return failure(`The tool failed. ${error.message}`);
        }
        return failure("The tool failed.");
    }
}
