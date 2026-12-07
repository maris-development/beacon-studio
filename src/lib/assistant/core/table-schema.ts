import { dataTypeToString } from "@/beacon-api/data-type";

export interface ColumnInfo {
    name: string;
    type: string;
    /** The raw `data_type` of the schema field. */
    dataType: unknown;
    nullable: boolean;
    description: string | null;
}

export interface TableSchemaInfo {
    description: string | null;
    columns: ColumnInfo[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function descriptionOf(metadata: unknown): string | null {
    if (!isRecord(metadata)) {
        return null;
    }
    for (const key of ["comment", "description"]) {
        const value = metadata[key];
        if (typeof value === "string" && value.trim() !== "") {
            return value.trim();
        }
    }
    return null;
}

/** Read the Arrow schema JSON of `tableSchema()`. Never throws. */
export function parseTableSchema(raw: unknown): TableSchemaInfo {
    if (!isRecord(raw) || !Array.isArray(raw.fields)) {
        return { description: null, columns: [] };
    }
    const columns: ColumnInfo[] = [];
    for (const field of raw.fields) {
        if (!isRecord(field) || typeof field.name !== "string") {
            continue;
        }
        columns.push({
            name: field.name,
            type: dataTypeToString(field.data_type),
            dataType: field.data_type,
            nullable: field.nullable !== false,
            description: descriptionOf(field.metadata)
        });
    }
    return { description: descriptionOf(raw.metadata), columns };
}
