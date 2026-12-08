import type { Provider } from "./provider";
import { ProviderError, type ToolDefinition } from "./chat-protocol";

export type ConnectionProblem = "network" | "unauthorized" | "notFound" | "server" | "noToolCall";

export interface ConnectionReport {
    reached: boolean;
    /** Null when the server has no /models. */
    modelFound: boolean | null;
    /** Null when an earlier step failed. */
    toolsWork: boolean | null;
    problem: ConnectionProblem | null;
}

export const PROBE_TOOL: ToolDefinition = {
    name: "report_ready",
    description: "Report that the assistant is ready.",
    parameters: { type: "object", properties: {} }
};

const PROBE_MESSAGE = "Call the report_ready tool.";

function problemOf(error: ProviderError): ConnectionProblem | null {
    if (error.kind === "network") {
        return "network";
    }
    if (error.kind === "http") {
        const status = error.status ?? 0;
        if (status === 401 || status === 403) {
            return "unauthorized";
        }
        if (status >= 500) {
            return "server";
        }
    }
    return null;
}

function matchesModel(list: string[], model: string): boolean {
    const wanted = model.trim().toLowerCase();
    return list.some((item) => {
        const name = item.trim().toLowerCase();
        return name === wanted || name === `${wanted}:latest`;
    });
}

/** Map a failed step to a problem. Rethrow what is not a provider failure. */
function classifyFailure(
    error: unknown,
    modelFound: boolean | null,
    step: "list" | "chat"
): ConnectionProblem | null {
    if (!(error instanceof ProviderError) || error.kind === "aborted") {
        throw error;
    }
    if (step === "chat" && error.kind === "http" && error.status === 404) {
        return "notFound";
    }
    const problem = problemOf(error);
    if (problem || step === "list") {
        return problem;
    }
    // An unmapped error after a missing model most likely means the model does not exist.
    if (modelFound === false) {
        return "notFound";
    }
    return "server";
}

/** Test the models list, then one chat call with a probe tool. */
export async function testConnection(
    provider: Provider,
    model: string,
    signal: AbortSignal
): Promise<ConnectionReport> {
    let reached = false;
    let modelFound: boolean | null = null;

    function failedReport(problem: ConnectionProblem, found: boolean | null): ConnectionReport {
        return { reached, modelFound: found, toolsWork: null, problem };
    }

    try {
        const models = await provider.listModels(signal);
        reached = true;
        modelFound = matchesModel(models, model);
    } catch (error) {
        const problem = classifyFailure(error, modelFound, "list");
        if (error instanceof ProviderError && error.kind === "http") {
            reached = true;
        }
        if (problem) {
            return failedReport(problem, null);
        }
        // Other errors of the list step leave the model unknown. The chat step decides.
    }

    try {
        const result = await provider.chat({
            messages: [{ role: "user", content: PROBE_MESSAGE }],
            tools: [PROBE_TOOL],
            signal
        });
        reached = true;
        const called = (result.message.toolCalls ?? []).some(
            (call) => call.name === PROBE_TOOL.name
        );
        if (called) {
            return { reached, modelFound, toolsWork: true, problem: null };
        }
        return { reached, modelFound, toolsWork: false, problem: "noToolCall" };
    } catch (error) {
        const problem = classifyFailure(error, modelFound, "chat") ?? "server";
        if (error instanceof ProviderError && error.kind === "http") {
            reached = true;
        }
        if (problem === "notFound") {
            return failedReport(problem, modelFound === true);
        }
        return failedReport(problem, modelFound);
    }
}
