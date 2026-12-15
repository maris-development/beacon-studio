import { persisted } from "svelte-local-storage-store";
import type { Writable } from "svelte/store";

// persisted parses without a guard, so a corrupt value would throw on every read.
function safeParse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

/** A localStorage store that normalizes every value on the way in and on the way out. */
export function persistedNormalized<T>(
    key: string,
    fallback: T,
    normalize: (raw: unknown) => T
): Writable<T> {
    const store = persisted<unknown>(key, fallback, {
        serializer: { parse: safeParse, stringify: JSON.stringify }
    });
    return {
        set: (value) => store.set(normalize(value)),
        update: (updater) => store.update((raw) => normalize(updater(normalize(raw)))),
        subscribe: (run) => store.subscribe((raw) => run(normalize(raw)))
    };
}
