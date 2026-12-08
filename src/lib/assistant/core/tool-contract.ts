import type { ViewId } from "./host-api";
import type { JsonSchema } from "./validate";

export const DENIED_ERROR = "The user did not approve.";

export interface AssistantPermissions {
    descriptions: boolean;
    statistics: boolean;
    rows: boolean;
    sql: boolean;
    ownLanguage: boolean;
    count: boolean;
}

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
    // The tool exists only while this permission is on.
    permission?: keyof AssistantPermissions;
    run(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/** Error with a message for the model. */
export class ToolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ToolError";
    }
}
