import { describe, expect, it } from "vitest";
import type { PageId } from "@/app-pages";
import type { BuilderBlock, BuilderHost, HostNode } from "../../host-api";
import { guardReasonText } from "../../tool-errors";
import { sqlReadTools, sqlTools } from "../sql";
import {
    DEV,
    makeBlock as sharedBlock,
    makeBuilder as sharedBuilder,
    makeHost,
    permissions,
    run as runTool,
    runRaw
} from "./fixtures";

const SQL_ON = permissions({ sql: true });

function makeBlock(overrides: Partial<BuilderBlock> = {}): BuilderBlock {
    return sharedBlock({
        name: "Untitled (1)",
        mode: "sql",
        compiled: null,
        sql: "SELECT 1",
        ...overrides
    });
}

function makeBuilder(
    block: BuilderBlock | null,
    page: PageId | null = "workbench",
    requireFilter = false
) {
    const writes: { id: string; sql: string }[] = [];
    const adds: string[] = [];
    const addNodes: (HostNode | null)[] = [];
    const builder = sharedBuilder({
        page: () => page,
        block: () => block,
        writeSql: (id, sql) => {
            writes.push({ id, sql });
            return { ...block, sql } as BuilderBlock;
        },
        addSqlBlock: (sql, node) => {
            adds.push(sql);
            addNodes.push(node);
            return makeBlock({ id: "b2", name: "Untitled (2)", sql });
        },
        requireFilter: () => requireFilter,
        querySql: () => ""
    });
    return { builder, writes, adds, addNodes };
}

async function run(
    builder: BuilderHost,
    name: string,
    args: Record<string, unknown> = {},
    permissions = SQL_ON
) {
    const tools = [...sqlReadTools(builder), ...sqlTools(makeHost(), builder)];
    if (name === "set_sql") {
        args = { node: null, title: null, ...args };
    }
    return runTool(tools, name, args, { permissions });
}

describe("get_sql", () => {
    it("get_sql returns the text of the active SQL block", async () => {
        const { builder } = makeBuilder(makeBlock());
        const result = await run(builder, "get_sql");
        expect(result.ok).toBe(true);
        expect(result.body).toEqual({
            node: "IHM",
            block: "Untitled (1)",
            mode: "sql",
            sql: "SELECT 1"
        });
    });

    it("get_sql refuses a builder block", async () => {
        const { builder } = makeBuilder(makeBlock({ mode: "builder", sql: "" }));
        const result = await run(builder, "get_sql");
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result.body)).toContain("get_query_sql");
    });

    it("get_sql refuses when no block is open", async () => {
        const { builder } = makeBuilder(null);
        const result = await run(builder, "get_sql");
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result.body)).toContain("No query block is open.");
    });

    it("get_sql reads the SQL block on the map page", async () => {
        const { builder } = makeBuilder(makeBlock(), "map");
        const result = await run(builder, "get_sql");
        expect(result.ok).toBe(true);
        expect(result.body.sql).toBe("SELECT 1");
    });

    it("get_sql refuses with no page", async () => {
        const { builder } = makeBuilder(makeBlock(), null);
        const result = await run(builder, "get_sql");
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result.body)).toContain("Open a Studio page first.");
    });
});

describe("set_sql", () => {
    it("set_sql writes into the active SQL block", async () => {
        const { builder, writes, adds } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 2" });
        expect(result.ok).toBe(true);
        expect(writes).toEqual([{ id: "b1", sql: "SELECT 2" }]);
        expect(adds).toEqual([]);
        expect(result.body.created).toBe(false);
        expect(result.body.sql).toBe("SELECT 2");
    });

    it("set_sql makes a SQL block from a builder block", async () => {
        const { builder, writes, adds } = makeBuilder(makeBlock({ mode: "builder", sql: "" }));
        const result = await run(builder, "set_sql", { sql: "SELECT 2" });
        expect(result.ok).toBe(true);
        expect(adds).toEqual(["SELECT 2"]);
        expect(writes).toEqual([]);
        expect(result.body.created).toBe(true);
    });

    it("set_sql makes a SQL block on the named node, and keeps a SQL block on another node", async () => {
        const { builder, writes, addNodes } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 2", node: "DEV" });
        expect(result.ok).toBe(true);
        expect(writes).toEqual([]);
        expect(addNodes).toEqual([DEV]);
    });

    it("set_sql writes into the active SQL block on the named node", async () => {
        const { builder, writes, adds } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 2", node: "IHM" });
        expect(result.ok).toBe(true);
        expect(writes).toEqual([{ id: "b1", sql: "SELECT 2" }]);
        expect(adds).toEqual([]);
    });

    it("set_sql makes a SQL block when no block is open", async () => {
        const { builder, writes, adds } = makeBuilder(null);
        const result = await run(builder, "set_sql", { sql: "SELECT 2" });
        expect(result.ok).toBe(true);
        expect(adds).toEqual(["SELECT 2"]);
        expect(writes).toEqual([]);
        expect(result.body.created).toBe(true);
    });

    it.each([
        "INSERT INTO t VALUES (1)",
        "SELECT 1; DROP TABLE t",
        "UPDATE t SET a = 1",
        "DELETE FROM t",
        "CREATE TABLE t (a INT)"
    ])("set_sql refuses each write word: %s", async (sql) => {
        const { builder, writes, adds } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql });
        expect(result.ok).toBe(false);
        expect(writes).toEqual([]);
        expect(adds).toEqual([]);
    });

    it("set_sql refuses a second statement", async () => {
        const { builder, writes, adds } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 1; SELECT 2" });
        expect(result.ok).toBe(false);
        expect(writes).toEqual([]);
        expect(adds).toEqual([]);
    });

    it("set_sql accepts a trailing semicolon", async () => {
        const { builder, writes } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 1;" });
        expect(result.ok).toBe(true);
        expect(writes).toEqual([{ id: "b1", sql: "SELECT 1;" }]);
    });

    it("refuses SQL above 20000 characters", async () => {
        const { builder, writes, adds } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 1 " + " ".repeat(20000) });
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result.body)).toContain("The SQL is longer than 20000 characters.");
        expect(writes).toEqual([]);
        expect(adds).toEqual([]);
    });

    it("refuses a write when the permission goes off", async () => {
        const { builder, writes, adds } = makeBuilder(makeBlock());
        const outcome = await runRaw(
            sqlTools(makeHost(), builder),
            "set_sql",
            { sql: "SELECT 2", node: null, title: null },
            {
                permissions: { ...SQL_ON, sql: false }
            }
        );
        expect(outcome.ok).toBe(false);
        expect(outcome.content).toContain("Writing SQL is off in the assistant settings.");
        expect(writes).toEqual([]);
        expect(adds).toEqual([]);
    });

    it("reports that Run needs a filter", async () => {
        const { builder } = makeBuilder(makeBlock(), "workbench", true);
        const without = await run(builder, "set_sql", { sql: "SELECT * FROM t" });
        expect(without.body.needs_filter).toBe(true);
        const limited = await run(builder, "set_sql", { sql: "SELECT * FROM t LIMIT 10" });
        expect(limited.body.needs_filter).toBe(false);
    });

    it("tells the model that Run is blocked", async () => {
        const { builder } = makeBuilder(makeBlock(), "workbench", true);
        const result = await run(builder, "set_sql", { sql: "SELECT * FROM t" });
        expect(result.body.note).toBe(
            "Run is blocked: the user setting needs a WHERE or LIMIT. Add a LIMIT, or tell the user."
        );
    });

    it("adds no note when Run is free", async () => {
        const { builder } = makeBuilder(makeBlock(), "workbench", true);
        const result = await run(builder, "set_sql", { sql: "SELECT * FROM t LIMIT 10" });
        expect("note" in result.body).toBe(false);
    });

    it("gives the guard key and its values in the refusal", async () => {
        const { builder } = makeBuilder(makeBlock());
        const result = await run(builder, "set_sql", { sql: "SELECT 1 FROM t WHERE DROP" });
        expect(result.ok).toBe(false);
        expect(result.body.error).toBe(
            'Studio refused the SQL: workbench.sql.guard.writeWord {"word":"DROP"}.'
        );
    });
});

describe("guardReasonText", () => {
    it("adds the values as JSON", () => {
        expect(
            guardReasonText({ key: "workbench.sql.guard.writeWord", values: { word: "DROP" } })
        ).toBe('workbench.sql.guard.writeWord {"word":"DROP"}');
    });

    it("gives the bare key without values", () => {
        expect(guardReasonText({ key: "workbench.sql.guard.empty" })).toBe(
            "workbench.sql.guard.empty"
        );
    });
});
