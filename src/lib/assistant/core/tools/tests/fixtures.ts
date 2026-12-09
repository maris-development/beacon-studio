import type { BuilderBlock, BuilderHost, HostNode, StudioHost } from "../../host-api";
import type { AssistantPermissions, ToolContext, ToolEntry } from "../../tool-contract";
import { runTool } from "../../tool-runner";

export const NODE: HostNode = { name: "IHM", url: "https://ihm.test" };
export const DEV: HostNode = { name: "DEV", url: "https://dev.test" };
export const COMPILED = { from: "ctd", select: [{ column: "TEMP" }] } as never;

export function permissions(overrides: Partial<AssistantPermissions> = {}): AssistantPermissions {
    return {
        descriptions: true,
        statistics: false,
        rows: false,
        sql: false,
        ownLanguage: false,
        count: false,
        ...overrides
    };
}

export function makeBlock(overrides: Partial<BuilderBlock> = {}): BuilderBlock {
    return {
        id: "b1",
        name: "Query 1",
        mode: "builder",
        draft: null,
        coordinateColumns: null,
        compiled: COMPILED,
        node: NODE,
        sql: "",
        ...overrides
    };
}

/** A builder host that answers with empty data. A test passes the methods it records. */
export function makeBuilder(overrides: Partial<BuilderHost> = {}): BuilderHost {
    return {
        page: () => "workbench",
        block: () => makeBlock(),
        builderBlock: async () => {
            throw new Error("not used");
        },
        tableBlock: async () => {
            throw new Error("not used");
        },
        targetBlock: async () => {
            throw new Error("not used");
        },
        pickTable: () => {
            throw new Error("not used");
        },
        writeDraft: () => {},
        querySql: (compiled) => `SQL of ${JSON.stringify(compiled)}`,
        countRows: async () => ({ count: 0, seconds: 0 }),
        writeSql: () => makeBlock(),
        addSqlBlock: () => makeBlock(),
        requireFilter: () => false,
        runReason: () => null,
        preview: async () => ({ columns: [], kinds: [], rows: [], truncated: false }),
        openView: async () => {},
        showResult: async () => ({ status: "done", rowCount: 0, cellLimit: null }),
        setChart: () => {},
        setMapCamera: () => {},
        ...overrides
    };
}

/** A studio host with two nodes and no tables. */
export function makeHost(overrides: Partial<StudioHost> = {}): StudioHost {
    const host: StudioHost = {
        node: () => NODE,
        nodes: () => [NODE, DEV],
        // A plain equality: the URL rule of Studio is tested against the real host.
        nodeByUrl: (url) => host.nodes().find((node) => node.url === url) ?? null,
        tables: async () => [],
        tableSchema: async () => ({ fields: [], metadata: {} }),
        datasets: async () => [],
        functions: async () => [],
        runSql: async () => ({ columns: [], kinds: [], rows: [], truncated: false }),
        ...overrides
    };
    return host;
}

/** Runs one tool call and gives the raw outcome. The context denies every approval unless the test passes its own. */
export function runRaw(
    entries: ToolEntry[],
    name: string,
    args: unknown = {},
    ctx: Partial<ToolContext> = {}
) {
    const full: ToolContext = {
        permissions: permissions(),
        signal: new AbortController().signal,
        approve: async () => false,
        ...ctx
    };
    return runTool(entries, { id: "c", name, arguments: JSON.stringify(args) }, full);
}

/** Runs one tool call and parses the content. */
export async function run(
    entries: ToolEntry[],
    name: string,
    args: unknown = {},
    ctx: Partial<ToolContext> = {}
) {
    const outcome = await runRaw(entries, name, args, ctx);
    return { ok: outcome.ok, body: JSON.parse(outcome.content) };
}
