export const PREVIEW_LIMIT = 100;
export const MODEL_ROW_LIMIT = 20;
export const CELL_LIMIT = 200;

export interface ColumnSummary {
    name: string;
    min: string | number | null;
    max: string | number | null;
    nulls: number;
}

type ModelCell = string | number | boolean | null;

function cutText(text: string): string {
    if (text.length > CELL_LIMIT) {
        return text.slice(0, CELL_LIMIT) + "…";
    }
    return text;
}

function dateText(value: Date): string {
    if (Number.isNaN(value.getTime())) {
        return "Invalid Date";
    }
    return value.toISOString();
}

function bigintCell(value: bigint): string | number {
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
        return Number(value);
    }
    return value.toString();
}

function objectText(value: object): string {
    try {
        return JSON.stringify(value, (_key, inner) => {
            if (typeof inner === "bigint") {
                return inner.toString();
            }
            return inner;
        });
    } catch {
        return String(value);
    }
}

function isBinary(value: unknown): value is ArrayBufferView {
    return ArrayBuffer.isView(value);
}

function modelCell(value: unknown): ModelCell {
    if (value === null || value === undefined) {
        return null;
    }
    if (typeof value === "number") {
        if (Number.isFinite(value)) {
            return value;
        }
        return String(value);
    }
    if (typeof value === "bigint") {
        const cell = bigintCell(value);
        if (typeof cell === "string") {
            return cutText(cell);
        }
        return cell;
    }
    if (typeof value === "boolean") {
        return value;
    }
    if (typeof value === "string") {
        return cutText(value);
    }
    if (value instanceof Date) {
        return dateText(value);
    }
    if (isBinary(value)) {
        return `<${value.byteLength} bytes>`;
    }
    if (typeof value === "object") {
        return cutText(objectText(value));
    }
    return cutText(String(value));
}

/** The rows as the model reads them: at most `max` rows, plain values, cut text. */
export function modelRows(
    rows: Record<string, unknown>[],
    max: number
): Record<string, ModelCell>[] {
    return rows.slice(0, max).map((row) => {
        const out: Record<string, ModelCell> = {};
        for (const [key, value] of Object.entries(row)) {
            out[key] = modelCell(value);
        }
        return out;
    });
}

interface Candidate {
    kind: "number" | "text" | "date";
    order: number | string;
    shown: string | number;
}

function candidateOf(value: unknown): Candidate | null {
    if (typeof value === "number") {
        if (Number.isNaN(value)) {
            return null;
        }
        return { kind: "number", order: value, shown: modelCell(value) as string | number };
    }
    if (typeof value === "bigint") {
        return { kind: "number", order: Number(value), shown: bigintCell(value) };
    }
    if (typeof value === "string") {
        return { kind: "text", order: value, shown: cutText(value) };
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return { kind: "date", order: value.getTime(), shown: dateText(value) };
    }
    return null;
}

/** Min, max and null count of each column. Binary, boolean and object values give no min or max. */
export function summariseColumns(
    columns: string[],
    rows: Record<string, unknown>[]
): ColumnSummary[] {
    return columns.map((name) => {
        let nulls = 0;
        let min: Candidate | null = null;
        let max: Candidate | null = null;
        for (const row of rows) {
            const value = row[name];
            if (value === null || value === undefined) {
                nulls += 1;
                continue;
            }
            const candidate = candidateOf(value);
            // Only values of the first kind count, so the compare stays in one type.
            if (!candidate || (min && min.kind !== candidate.kind)) {
                continue;
            }
            if (!min || candidate.order < min.order) {
                min = candidate;
            }
            if (!max || candidate.order > max.order) {
                max = candidate;
            }
        }
        return { name, min: min?.shown ?? null, max: max?.shown ?? null, nulls };
    });
}
