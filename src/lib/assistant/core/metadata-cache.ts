import { parseFunctions, type FnMeta } from "@/sql/completion";
import type { HostNode, StudioHost } from "./host-api";
import { parseTableSchema, type TableSchemaInfo } from "./table-schema";

const SCHEMA_CONCURRENCY = 4;

/** Table names and schemas for each node URL, for the page session. */
export class MetadataCache {
    private readonly host: StudioHost;
    private readonly tableLists = new Map<string, Promise<string[]>>();
    private readonly functionLists = new Map<string, Promise<FnMeta[]>>();
    private readonly schemaCache = new Map<string, Promise<TableSchemaInfo>>();

    constructor(host: StudioHost) {
        this.host = host;
    }

    tables(node: HostNode): Promise<string[]> {
        return this.cached(this.tableLists, node.url, () => this.host.tables(node));
    }

    functions(node: HostNode): Promise<FnMeta[]> {
        return this.cached(this.functionLists, node.url, async () =>
            parseFunctions(await this.host.functions(node))
        );
    }

    schema(node: HostNode, table: string): Promise<TableSchemaInfo> {
        // A JSON key cannot mix up a node URL and a table name.
        const key = JSON.stringify([node.url, table]);
        return this.cached(this.schemaCache, key, async () =>
            parseTableSchema(await this.host.tableSchema(node, table))
        );
    }

    async schemas(node: HostNode, tables: string[]): Promise<Map<string, TableSchemaInfo | null>> {
        const result = new Map<string, TableSchemaInfo | null>();
        let next = 0;
        const worker = async () => {
            while (next < tables.length) {
                const table = tables[next];
                next += 1;
                try {
                    result.set(table, await this.schema(node, table));
                } catch {
                    result.set(table, null);
                }
            }
        };
        const workers = Array.from({ length: Math.min(SCHEMA_CONCURRENCY, tables.length) }, worker);
        await Promise.all(workers);
        return result;
    }

    // A failed call leaves the cache, so the next call tries again.
    private cached<T>(
        map: Map<string, Promise<T>>,
        key: string,
        load: () => Promise<T>
    ): Promise<T> {
        const existing = map.get(key);
        if (existing) {
            return existing;
        }
        const promise = load();
        map.set(key, promise);
        promise.catch(() => {
            if (map.get(key) === promise) {
                map.delete(key);
            }
        });
        return promise;
    }
}
