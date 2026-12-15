import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

const DB_NAME = "beacon-studio.assistant-vault";
const URL_A = "http://localhost:11434/v1";

async function load() {
    vi.resetModules();
    return await import("../token-vault");
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function readAll(store: string): Promise<unknown[]> {
    const db = await request(indexedDB.open(DB_NAME));
    try {
        return await request(db.transaction(store).objectStore(store).getAll());
    } finally {
        db.close();
    }
}

describe("token-vault", () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        vi.stubGlobal("indexedDB", new IDBFactory());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("stores the token for the session only by default", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", false);
        expect(store.getToken(URL_A)).toBe("t");
        expect(await store.isRemembered()).toBe(false);
    });

    it("drops the token when the base URL origin changes", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", false);
        expect(store.getToken("http://other:11434/v1")).toBeNull();
    });

    it("gives null for an unparseable base URL", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", false);
        expect(store.getToken("not a url")).toBeNull();
        await expect(store.setToken("not a url", "secret-token", false)).rejects.toThrow();
        await store.setToken("not a url", "secret-token", false).catch((error: Error) => {
            expect(error.message).not.toContain("secret-token");
            expect(error.message).not.toContain("not a url");
        });
    });

    it("keeps the token for another path on the same origin", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", false);
        expect(store.getToken("http://localhost:11434/other/path")).toBe("t");
        expect(store.getToken(" http://localhost:11434/v1 ")).toBe("t");
    });

    it("remembers the token encrypted", async () => {
        const store = await load();
        await store.setToken(URL_A, "t-s3cret-token", true);
        expect(await store.isRemembered()).toBe(true);
        const records = await readAll("vault");
        expect(records.length).toBeGreaterThan(0);
        let keys = 0;
        let entries = 0;
        for (const record of records) {
            if (record instanceof CryptoKey) {
                keys++;
                expect(record.extractable).toBe(false);
                continue;
            }
            entries++;
            const fields = Object.values(record as Record<string, unknown>);
            expect(fields.length).toBeGreaterThan(0);
            for (const field of fields) {
                if (field instanceof ArrayBuffer || ArrayBuffer.isView(field)) {
                    const bytes =
                        field instanceof ArrayBuffer
                            ? new Uint8Array(field)
                            : new Uint8Array(field.buffer, field.byteOffset, field.byteLength);
                    expect(new TextDecoder().decode(bytes)).not.toContain("t-s3cret-token");
                } else {
                    expect(JSON.stringify(field)).not.toContain("t-s3cret-token");
                }
            }
        }
        expect(keys).toBe(1);
        expect(entries).toBe(1);
    });

    it("does not bring back a token cleared during a save", async () => {
        const store = await load();
        const saving = store.setToken(URL_A, "t", true);
        await store.clearToken();
        await saving;
        expect(store.getToken(URL_A)).toBeNull();
        expect(await store.isRemembered()).toBe(false);
    });

    it("does not bring back a token cleared during a restore", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", true);
        sessionStorage.clear();
        const fresh = await load();
        const restoring = fresh.restoreToken();
        await fresh.clearToken();
        await restoring;
        expect(fresh.getToken(URL_A)).toBeNull();
        expect(await fresh.isRemembered()).toBe(false);
    });

    it("drops a vault entry that does not decrypt", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", true);
        const db = await request(indexedDB.open(DB_NAME));
        try {
            const tx = db.transaction("vault", "readwrite");
            const os = tx.objectStore("vault");
            const entry = (await request(os.get("token"))) as { ciphertext: ArrayBuffer };
            const bytes = new Uint8Array(entry.ciphertext);
            bytes[0] ^= 1;
            os.put({ ...entry, ciphertext: bytes.buffer }, "token");
            await new Promise((resolve) => (tx.oncomplete = resolve));
        } finally {
            db.close();
        }
        sessionStorage.clear();
        const fresh = await load();
        await expect(fresh.restoreToken()).resolves.toBeUndefined();
        expect(fresh.getToken(URL_A)).toBeNull();
        expect(await fresh.isRemembered()).toBe(false);
    });

    it("treats a non-http scheme as an unparseable URL", async () => {
        const store = await load();
        await expect(store.setToken("foo:x", "t", false)).rejects.toThrow();
        await store.setToken(URL_A, "t", false);
        expect(store.getToken("foo:x")).toBeNull();
        expect(store.getToken("data:text/plain,a")).toBeNull();
    });

    it("forgets an older vault entry when the save fails", async () => {
        const store = await load();
        await store.setToken(URL_A, "old", true);
        const spy = vi.spyOn(crypto.subtle, "encrypt").mockRejectedValue(new Error("x"));
        await store.setToken("http://other:1/v1", "new", true);
        spy.mockRestore();
        expect(store.getToken("http://other:1/v1")).toBe("new");
        expect(await store.isRemembered()).toBe(false);
    });

    it("restores a remembered token into a new session", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", true);
        sessionStorage.clear();
        const fresh = await load();
        expect(fresh.getToken(URL_A)).toBeNull();
        await fresh.restoreToken();
        expect(fresh.getToken(URL_A)).toBe("t");
        expect(fresh.getToken("http://other:1/v1")).toBeNull();
    });

    it("does not overwrite a session token on restore", async () => {
        const store = await load();
        await store.setToken(URL_A, "old", true);
        sessionStorage.clear();
        await store.setToken(URL_A, "new", false);
        await store.restoreToken();
        expect(store.getToken(URL_A)).toBe("new");
    });

    it("clears session and vault", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", true);
        await store.clearToken();
        expect(store.getToken(URL_A)).toBeNull();
        expect(await store.isRemembered()).toBe(false);
    });

    it("removes an older vault entry when remember is false", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", true);
        await store.setToken(URL_A, "t2", false);
        expect(await store.isRemembered()).toBe(false);
        expect(store.getToken(URL_A)).toBe("t2");
    });

    it("treats a blank token like clear", async () => {
        const store = await load();
        await store.setToken(URL_A, "t", true);
        await store.setToken(URL_A, "   ", true);
        expect(store.getToken(URL_A)).toBeNull();
        expect(await store.isRemembered()).toBe(false);
    });

    it("savedTokenOrigin follows save, clear and restore", async () => {
        const { get } = await import("svelte/store");
        const store = await load();
        expect(get(store.savedTokenOrigin)).toBeNull();
        await store.setToken(URL_A, "t", true);
        expect(get(store.savedTokenOrigin)).toBe("http://localhost:11434");
        await store.clearToken();
        expect(get(store.savedTokenOrigin)).toBeNull();
        await store.setToken(URL_A, "t", true);
        sessionStorage.clear();
        const fresh = await load();
        expect(get(fresh.savedTokenOrigin)).toBeNull();
        await fresh.restoreToken();
        expect(get(fresh.savedTokenOrigin)).toBe("http://localhost:11434");
    });

    it("works without IndexedDB", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const store = await load();
        await store.restoreToken();
        await store.setToken(URL_A, "t", false);
        expect(store.getToken(URL_A)).toBe("t");
        expect(await store.isRemembered()).toBe(false);
        await store.clearToken();
    });
});
