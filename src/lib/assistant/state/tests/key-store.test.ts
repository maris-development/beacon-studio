import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

const DB_NAME = "beacon-studio.assistant-vault";
const URL_A = "http://localhost:11434/v1";

async function load() {
    vi.resetModules();
    return await import("../key-store");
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

describe("key-store", () => {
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
        for (const record of records) {
            expect(JSON.stringify(record)).not.toContain("t-s3cret-token");
        }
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
