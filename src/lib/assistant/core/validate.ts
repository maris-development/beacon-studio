export type JsonSchema = Record<string, unknown>;

export type ValidateResult = { ok: true; value: unknown } | { ok: false; error: string };

const TYPE_WORDS: Record<string, string> = {
    object: "an object",
    string: "a string",
    integer: "an integer",
    number: "a number",
    boolean: "a boolean",
    array: "an array",
    null: "null"
};

class SchemaError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typesOf(schema: JsonSchema): string[] {
    const type = schema.type;
    if (typeof type === "string") {
        return [type];
    }
    if (Array.isArray(type)) {
        return type.filter((item): item is string => typeof item === "string");
    }
    return [];
}

function hasType(value: unknown, type: string): boolean {
    switch (type) {
        case "object":
            return isRecord(value);
        case "string":
            return typeof value === "string";
        case "integer":
            return typeof value === "number" && Number.isInteger(value);
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "boolean":
            return typeof value === "boolean";
        case "array":
            return Array.isArray(value);
        case "null":
            return value === null;
        default:
            return false;
    }
}

function fail(path: string, text: string): never {
    throw new SchemaError(`${path}: ${text}`);
}

function childPath(path: string, key: string): string {
    if (path === "") {
        return key;
    }
    return `${path}.${key}`;
}

function check(schema: JsonSchema, value: unknown, path: string): unknown {
    const label = path || "arguments";
    const types = typesOf(schema);
    if (types.length > 0 && !types.some((type) => hasType(value, type))) {
        fail(label, `must be ${types.map((type) => TYPE_WORDS[type] ?? type).join(" or ")}`);
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        fail(label, `must be one of ${schema.enum.map((item) => JSON.stringify(item)).join(", ")}`);
    }
    if (typeof value === "number") {
        if (typeof schema.minimum === "number" && value < schema.minimum) {
            fail(label, `must be at least ${schema.minimum}`);
        }
        if (typeof schema.maximum === "number" && value > schema.maximum) {
            fail(label, `must be at most ${schema.maximum}`);
        }
    }
    if (typeof value === "string") {
        if (typeof schema.minLength === "number" && value.length < schema.minLength) {
            fail(label, `must have at least ${schema.minLength} characters`);
        }
        if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
            fail(label, `must have at most ${schema.maxLength} characters`);
        }
    }
    if (Array.isArray(value)) {
        return checkArray(schema, value, label);
    }
    if (isRecord(value)) {
        return checkObject(schema, value, path);
    }
    return value;
}

function checkArray(schema: JsonSchema, value: unknown[], label: string): unknown[] {
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
        fail(label, `must have at most ${schema.maxItems} items`);
    }
    const items = schema.items;
    if (!isRecord(items)) {
        return [...value];
    }
    return value.map((item, index) => check(items, item, `${label}[${index}]`));
}

function checkObject(schema: JsonSchema, value: Record<string, unknown>, path: string): unknown {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
        const property = properties[key];
        if (!isRecord(property)) {
            if (schema.additionalProperties === false) {
                fail(childPath(path, key), "unknown key");
            }
            result[key] = value[key];
            continue;
        }
        result[key] = check(property, value[key], childPath(path, key));
    }
    for (const key of required) {
        if (typeof key !== "string" || key in value) {
            continue;
        }
        const property = properties[key];
        // Small models often leave out a nullable key, so it reads as null.
        if (isRecord(property) && typesOf(property).includes("null")) {
            result[key] = null;
        } else {
            fail(childPath(path, key), "is required");
        }
    }
    return result;
}

/** Check a value against a JSON Schema subset, and return a copy with missing nullable keys set to null. */
export function validateArgs(schema: JsonSchema, value: unknown): ValidateResult {
    try {
        return { ok: true, value: check(schema, value, "") };
    } catch (error) {
        if (error instanceof SchemaError) {
            return { ok: false, error: error.message };
        }
        throw error;
    }
}
