import { beforeEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
    deviceKey,
    requestResult,
    transactionDone,
    vaultAvailable,
    withVaultDb,
    type VaultSpec
} from "../idb-vault";

const SPEC: VaultSpec = {
    name: "test.vault",
    version: 1,
    stores: { keys: undefined, entries: { keyPath: "id" } }
};

beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
});

describe("idb-vault", () => {
    it("reports that the vault is available", () => {
        expect(vaultAvailable()).toBe(true);
    });

    it("creates the stores of the spec", async () => {
        await withVaultDb(SPEC, async (db) => {
            expect(Array.from(db.objectStoreNames).sort()).toEqual(["entries", "keys"]);
            const store = db.transaction("entries", "readwrite").objectStore("entries");
            expect(store.keyPath).toBe("id");
            const tx = db.transaction("entries", "readwrite");
            tx.objectStore("entries").put({ id: "a" });
            await transactionDone(tx);
            const rows = await requestResult(
                db.transaction("entries").objectStore("entries").getAll()
            );
            expect(rows).toEqual([{ id: "a" }]);
        });
    });

    it("deletes the old stores on a version upgrade", async () => {
        await withVaultDb(SPEC, async (db) => {
            const tx = db.transaction("entries", "readwrite");
            tx.objectStore("entries").put({ id: "a" });
            await transactionDone(tx);
        });
        const next: VaultSpec = { name: SPEC.name, version: 2, stores: { other: undefined } };
        await withVaultDb(next, async (db) => {
            expect(Array.from(db.objectStoreNames)).toEqual(["other"]);
        });
    });

    it("gives the same device key on a second call", async () => {
        const first = await withVaultDb(SPEC, (db) => deviceKey(db, "keys", "device"));
        const second = await withVaultDb(SPEC, (db) => deviceKey(db, "keys", "device"));
        expect(second).toBeInstanceOf(CryptoKey);
        const data = new Uint8Array(12);
        const iv = new Uint8Array(12);
        const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, first, data);
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, second, sealed);
        expect(new Uint8Array(plain)).toEqual(data);
    });

    it("makes a key that cannot be exported", async () => {
        const key = await withVaultDb(SPEC, (db) => deviceKey(db, "keys", "device"));
        expect(key.extractable).toBe(false);
        await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
    });
});
