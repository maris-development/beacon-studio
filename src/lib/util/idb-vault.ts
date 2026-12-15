export type VaultSpec = {
    name: string;
    version: number;
    stores: Record<string, IDBObjectStoreParameters | undefined>;
};

export function vaultAvailable(): boolean {
    return typeof indexedDB !== "undefined" && !!globalThis.crypto?.subtle;
}

export function requestResult<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

function openDb(spec: VaultSpec): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(spec.name, spec.version);
        req.onupgradeneeded = () => {
            const db = req.result;
            // A new format version discards every old store.
            for (const name of Array.from(db.objectStoreNames)) {
                db.deleteObjectStore(name);
            }
            for (const [name, options] of Object.entries(spec.stores)) {
                db.createObjectStore(name, options);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error("Vault database is blocked"));
    });
}

export async function withVaultDb<T>(
    spec: VaultSpec,
    fn: (db: IDBDatabase) => Promise<T>
): Promise<T> {
    const db = await openDb(spec);
    try {
        return await fn(db);
    } finally {
        db.close();
    }
}

export async function deviceKey(db: IDBDatabase, store: string, id: string): Promise<CryptoKey> {
    const existing = await requestResult<CryptoKey | undefined>(
        db.transaction(store).objectStore(store).get(id)
    );
    if (existing) {
        return existing;
    }
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt"
    ]);
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(key, id);
    await transactionDone(tx);
    return key;
}
