export interface HostNode {
    name: string;
    url: string;
}

export interface DatasetRow {
    path: string;
    format: string;
    size: number | null;
}

/** What the assistant tools need from Studio. Only `host/` implements it. */
export interface StudioHost {
    node(): HostNode | null;
    tables(node: HostNode): Promise<string[]>;
    tableSchema(node: HostNode, table: string): Promise<unknown>;
    datasets(
        node: HostNode,
        options: { pattern: string | null; limit: number }
    ): Promise<DatasetRow[]>;
}
