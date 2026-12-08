export const PREVIEW_LIMIT = 100;
export const MODEL_ROW_LIMIT = 20;
export const MODEL_TEXT_LIMIT = 200;

export interface ColumnSummary {
    name: string;
    min: string | number | null;
    max: string | number | null;
    nulls: number;
}

type ModelCell = string | number | boolean | null;

export type DateKind = "date" | "timestamp";

// Epoch milliseconds of a number, bigint or Date, or null when it is no valid time.
function epochOf(value: unknown): number | null {
    let ms = Number.NaN;
    if (typeof value === "number") {
        ms = value;
    } else if (typeof value === "bigint") {
        ms = Number(value);
    } else if (value instanceof Date) {
        ms = value.getTime();
    }
    if (Number.isNaN(new Date(ms).getTime())) {
        return null;
    }
    return ms;
}

function timeText(ms: number, kind: DateKind): string {
    const text = new Date(ms).toISOString();
    if (kind === "date") {
        return text.slice(0, 10);
    }
    return text;
}

function dateKindOf(kind: string | undefined): DateKind | null {
    if (kind === "date" || kind === "timestamp") {
        return kind;
    }
    return null;
}

function cutText(text: string): string {
    if (text.length > MODEL_TEXT_LIMIT) {
        return text.slice(0, MODEL_TEXT_LIMIT) + "…";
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

function modelCell(value: unknown, dateKind: DateKind | null = null): ModelCell {
    if (value === null || value === undefined) {
        return null;
    }
    if (dateKind) {
        const ms = epochOf(value);
        if (ms !== null) {
            return timeText(ms, dateKind);
        }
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
    max: number,
    columns: string[] = [],
    kinds: string[] = []
): Record<string, ModelCell>[] {
    return rows.slice(0, max).map((row) => {
        const out: Record<string, ModelCell> = {};
        for (const [key, value] of Object.entries(row)) {
            out[key] = modelCell(value, dateKindOf(kinds[columns.indexOf(key)]));
        }
        return out;
    });
}

interface RankedValue {
    kind: "number" | "text" | "date";
    order: number | string;
    shown: string | number;
}

function candidateOf(value: unknown, dateKind: DateKind | null): RankedValue | null {
    if (dateKind) {
        const ms = epochOf(value);
        if (ms !== null) {
            return { kind: "date", order: ms, shown: timeText(ms, dateKind) };
        }
    }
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
    rows: Record<string, unknown>[],
    kinds: string[] = []
): ColumnSummary[] {
    return columns.map((name, index) => {
        const dateKind = dateKindOf(kinds[index]);
        let nulls = 0;
        let min: RankedValue | null = null;
        let max: RankedValue | null = null;
        for (const row of rows) {
            const value = row[name];
            if (value === null || value === undefined) {
                nulls += 1;
                continue;
            }
            const candidate = candidateOf(value, dateKind);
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
