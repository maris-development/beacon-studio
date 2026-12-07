import {
    isDateDataType,
    isDictionaryOfStrings,
    isNumericDataType,
    isStringDataType,
    isTemporalDataType
} from "@/beacon-api/data-type";
import type { DataType } from "@/beacon-api/types";
import type { QueryDraft, SelectedField } from "@/query/draft";
import type { ParameterFilterType, SelectedFilterType } from "@/query/filter-types";
import { filterLabel } from "@/query/seed-hydration";
import { makeRingSelection, type CoordinatePair } from "@/geo/spatial-selection";
import type { ColumnInfo } from "./table-schema";

export type FilterOp =
    | "between"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "eq"
    | "neq"
    | "is_null"
    | "is_not_null";

export interface FilterInput {
    op: FilterOp;
    value: string | number | null;
    min: string | number | null;
    max: string | number | null;
}

export type ColumnKind = "numeric" | "string" | "dictionary" | "timestamp" | "date" | "other";

export type EditResult = { ok: true; draft: QueryDraft } | { ok: false; error: string };

export interface Box {
    west: number;
    south: number;
    east: number;
    north: number;
}

type ValueKind = "numeric" | "string" | "timestamp";

const ZONELESS_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

const DICTIONARY_OPS: FilterOp[] = ["eq", "neq", "is_null", "is_not_null"];
const NULL_OPS: FilterOp[] = ["is_null", "is_not_null"];

const OP_PREFIX: Record<string, string> = {
    gt: "greater_than",
    gte: "greater_than_or_equals",
    lt: "less_than",
    lte: "less_than_or_equals",
    eq: "equals",
    neq: "not_equals"
};

export function columnKind(dataType: unknown): ColumnKind {
    if (isDateDataType(dataType)) {
        return "date";
    }
    if (isTemporalDataType(dataType)) {
        return "timestamp";
    }
    if (isNumericDataType(dataType)) {
        return "numeric";
    }
    if (isStringDataType(dataType)) {
        return "string";
    }
    if (isDictionaryOfStrings(dataType)) {
        return "dictionary";
    }
    return "other";
}

export function withTable(draft: QueryDraft, table: string): QueryDraft {
    return { ...draft, tableName: table, selectedFields: [], spatialFilter: null };
}

export function withColumns(draft: QueryDraft, columns: ColumnInfo[]): QueryDraft {
    const selectedFields = columns.map((column): SelectedField => {
        const kept = draft.selectedFields.find((field) => field.name === column.name);
        if (kept) {
            return kept;
        }
        return { name: column.name, type: column.dataType as DataType, selected_filters: [] };
    });
    return { ...draft, selectedFields };
}

function fail(error: string): EditResult {
    return { ok: false, error };
}

function allowedOps(kind: ColumnKind): FilterOp[] | null {
    if (kind === "dictionary") {
        return DICTIONARY_OPS;
    }
    if (kind === "other") {
        return NULL_OPS;
    }
    return null;
}

function valueKindOf(kind: ColumnKind): ValueKind {
    if (kind === "numeric") {
        return "numeric";
    }
    if (kind === "timestamp" || kind === "date") {
        return "timestamp";
    }
    return "string";
}

function describeValue(value: string | number | null): string {
    return JSON.stringify(value);
}

// Read one value for the column kind. A string gives the error text.
function readValue(
    column: ColumnInfo,
    kind: ColumnKind,
    value: string | number | null
): { value: string | number } | { error: string } {
    if (value === null || value === undefined || value === "") {
        return { error: `Column "${column.name}" needs a value.` };
    }
    if (kind === "numeric") {
        const number = typeof value === "number" ? value : Number(value);
        if (typeof value === "string" && value.trim() === "") {
            return {
                error: `Column "${column.name}" is a number column. Got ${describeValue(value)}.`
            };
        }
        if (!Number.isFinite(number)) {
            return {
                error: `Column "${column.name}" is a number column. Got ${describeValue(value)}. Use a finite number.`
            };
        }
        return { value: number };
    }
    if (kind === "timestamp" || kind === "date") {
        // A date-time with no zone counts as UTC, like the builder input.
        const zoned =
            typeof value === "string" && ZONELESS_DATE_TIME.test(value) ? `${value}Z` : value;
        const time = typeof zoned === "string" ? Date.parse(zoned) : Number.NaN;
        if (Number.isNaN(time)) {
            if (kind === "date") {
                return {
                    error: `Column "${column.name}" is a date column. Use a date such as 2020-01-31. Got ${describeValue(value)}.`
                };
            }
            return {
                error: `Column "${column.name}" is a timestamp column. Use an ISO time such as 2020-01-31T12:00:00Z. Got ${describeValue(value)}.`
            };
        }
        const iso = new Date(time).toISOString();
        if (kind === "date") {
            return { value: iso.slice(0, 10) };
        }
        // Seconds precision, as the builder writes it. Keep milliseconds only when set.
        return { value: iso.replace(/\.000Z$/, "Z") };
    }
    return { value: String(value) };
}

function makeFilter(
    valueKind: ValueKind,
    op: FilterOp,
    first: string | number,
    second: string | number | null
): ParameterFilterType {
    if (op === "between") {
        return { type: `range_${valueKind}`, min: first, max: second } as ParameterFilterType;
    }
    return { type: `${OP_PREFIX[op]}_${valueKind}`, value: first } as ParameterFilterType;
}

function toSelected(filter: ParameterFilterType): SelectedFilterType {
    return { label: filterLabel(filter), filter_value: filter };
}

function buildFilter(
    column: ColumnInfo,
    kind: ColumnKind,
    input: FilterInput
): EditResult | ParameterFilterType {
    const allowed = allowedOps(kind);
    if (allowed && !allowed.includes(input.op)) {
        return fail(
            `Column "${column.name}" is a ${kind} column. It takes only: ${allowed.join(", ")}. Got "${input.op}".`
        );
    }
    if (input.op === "is_null" || input.op === "is_not_null") {
        return { type: input.op };
    }
    const valueKind = valueKindOf(kind);
    if (input.op === "between") {
        if (input.min === null || input.max === null) {
            return fail(`Filter "between" on column "${column.name}" needs min and max.`);
        }
        const min = readValue(column, kind, input.min);
        if ("error" in min) {
            return fail(min.error);
        }
        const max = readValue(column, kind, input.max);
        if ("error" in max) {
            return fail(max.error);
        }
        return makeFilter(valueKind, input.op, min.value, max.value);
    }
    if (input.value === null) {
        return fail(`Filter "${input.op}" on column "${column.name}" needs a value.`);
    }
    const value = readValue(column, kind, input.value);
    if ("error" in value) {
        return fail(value.error);
    }
    return makeFilter(valueKind, input.op, value.value, null);
}

function isResult(value: EditResult | ParameterFilterType): value is EditResult {
    return "ok" in value;
}

function withField(
    draft: QueryDraft,
    column: ColumnInfo,
    update: (field: SelectedField) => SelectedField
): QueryDraft {
    const exists = draft.selectedFields.some((field) => field.name === column.name);
    if (!exists) {
        const added: SelectedField = {
            name: column.name,
            type: column.dataType as DataType,
            selected_filters: []
        };
        return { ...draft, selectedFields: [...draft.selectedFields, update(added)] };
    }
    return {
        ...draft,
        selectedFields: draft.selectedFields.map((field) =>
            field.name === column.name ? update(field) : field
        )
    };
}

export function withColumnFilters(
    draft: QueryDraft,
    column: ColumnInfo,
    filters: FilterInput[]
): EditResult {
    const kind = columnKind(column.dataType);
    const built: SelectedFilterType[] = [];
    for (const input of filters) {
        const filter = buildFilter(column, kind, input);
        if (isResult(filter)) {
            return filter;
        }
        built.push(toSelected(filter));
    }
    return {
        ok: true,
        draft: withField(draft, column, (field) => ({ ...field, selected_filters: built }))
    };
}

export function withTimeRange(
    draft: QueryDraft,
    column: ColumnInfo,
    start: string | null,
    end: string | null
): EditResult {
    const kind = columnKind(column.dataType);
    if (kind !== "timestamp" && kind !== "date") {
        return fail(`Column "${column.name}" is not a time column. Its type is ${column.type}.`);
    }
    let input: FilterInput | null = null;
    if (start !== null && end !== null) {
        input = { op: "between", value: null, min: start, max: end };
    } else if (start !== null) {
        input = { op: "gte", value: start, min: null, max: null };
    } else if (end !== null) {
        input = { op: "lte", value: end, min: null, max: null };
    }
    let added: SelectedFilterType[] = [];
    if (input) {
        const filter = buildFilter(column, kind, input);
        if (isResult(filter)) {
            return filter;
        }
        added = [toSelected(filter)];
    }
    return {
        ok: true,
        draft: withField(draft, column, (field) => ({
            ...field,
            selected_filters: [
                ...field.selected_filters.filter(
                    (filter) => !filter.filter_value.type.endsWith("_timestamp")
                ),
                ...added
            ]
        }))
    };
}

export function withBox(draft: QueryDraft, box: Box, pair: CoordinatePair | null): EditResult {
    if (!pair) {
        return fail("Select a latitude and a longitude column first.");
    }
    const { west, south, east, north } = box;
    if (![west, south, east, north].every(Number.isFinite)) {
        return fail("The box needs four finite numbers: west, south, east and north.");
    }
    if (south < -90 || north > 90 || south >= north) {
        return fail(
            `South ${south} and north ${north} must lie within -90 to 90, with south below north.`
        );
    }
    if (west < -180 || west > 180 || east < -180 || east > 180) {
        return fail(`West ${west} and east ${east} must lie within -180 to 180.`);
    }
    if (west === east) {
        return fail(`West ${west} and east ${east} must differ.`);
    }
    // A box over the antimeridian gets an east value above 180.
    const wrappedEast = west > east ? east + 360 : east;
    const ring: [number, number][] = [
        [west, south],
        [wrappedEast, south],
        [wrappedEast, north],
        [west, north],
        [west, south]
    ];
    return { ok: true, draft: { ...draft, spatialFilter: makeRingSelection("box", ring) } };
}

const REVERSE_OPS: Record<string, FilterOp> = {
    greater_than: "gt",
    greater_than_or_equals: "gte",
    less_than: "lt",
    less_than_or_equals: "lte",
    equals: "eq",
    not_equals: "neq"
};

export function describeFilter(filter: ParameterFilterType): FilterInput {
    if (filter.type === "is_null" || filter.type === "is_not_null") {
        return { op: filter.type, value: null, min: null, max: null };
    }
    if ("min" in filter || "max" in filter || filter.type.startsWith("range_")) {
        const range = filter as { min?: string | number; max?: string | number };
        return { op: "between", value: null, min: range.min ?? null, max: range.max ?? null };
    }
    const prefix = filter.type.replace(/_(numeric|string|timestamp)$/, "");
    const single = filter as { value?: string | number };
    return { op: REVERSE_OPS[prefix] ?? "eq", value: single.value ?? null, min: null, max: null };
}
