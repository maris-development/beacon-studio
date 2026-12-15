/**
 * Encrypted storage for remembered admin sign-ins.
 *
 * IndexedDB holds one non-extractable AES-GCM key and one encrypted entry for each node.
 * The vault knows nothing about sessions. A format change bumps `VAULT_VERSION`.
 */

import {
    deviceKey,
    requestResult,
    transactionDone,
    vaultAvailable,
    withVaultDb,
    type VaultSpec
} from "@/util/idb-vault";

const DB_NAME = "beacon-studio.admin-vault";
const KEYS = "keys";
const ENTRIES = "entries";
const KEY_ID = "device";

export const VAULT_VERSION = 1;

export type SecretKind = "password";

export type RememberedSecret = {
    nodeId: string;
    nodeUrl: string;
    username: string;
    kind: SecretKind;
    secret: string;
};

type StoredEntry = {
    nodeId: string;
    nodeUrl: string;
    username: string;
    kind: SecretKind;
    iv: Uint8Array;
    ciphertext: ArrayBuffer;
};

export { vaultAvailable };

const SPEC: VaultSpec = {
    name: DB_NAME,
    version: VAULT_VERSION,
    stores: { [KEYS]: undefined, [ENTRIES]: { keyPath: "nodeId" } }
};

function withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
    return withVaultDb(SPEC, fn);
}

// The ciphertext binds to node, URL and kind, so a copied entry fails to decrypt.
function boundData(nodeId: string, nodeUrl: string, kind: string): Uint8Array {
    return new TextEncoder().encode(`${nodeId}\n${nodeUrl}\n${kind}`);
}

export async function saveRemembered(entry: RememberedSecret): Promise<void> {
    if (!vaultAvailable()) {
        throw new Error("Vault is not available");
    }
    await withDb(async (db) => {
        const key = await deviceKey(db, KEYS, KEY_ID);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
            {
                name: "AES-GCM",
                iv,
                additionalData: boundData(entry.nodeId, entry.nodeUrl, entry.kind) as BufferSource
            },
            key,
            new TextEncoder().encode(entry.secret)
        );
        const stored: StoredEntry = {
            nodeId: entry.nodeId,
            nodeUrl: entry.nodeUrl,
            username: entry.username,
            kind: entry.kind,
            iv,
            ciphertext
        };
        const tx = db.transaction(ENTRIES, "readwrite");
        tx.objectStore(ENTRIES).put(stored);
        await transactionDone(tx);
    });
}

async function decrypt(key: CryptoKey, stored: StoredEntry): Promise<RememberedSecret> {
    const plain = await crypto.subtle.decrypt(
        {
            name: "AES-GCM",
            iv: stored.iv as BufferSource,
            additionalData: boundData(stored.nodeId, stored.nodeUrl, stored.kind) as BufferSource
        },
        key,
        stored.ciphertext
    );
    return {
        nodeId: stored.nodeId,
        nodeUrl: stored.nodeUrl,
        username: stored.username,
        kind: stored.kind,
        secret: new TextDecoder().decode(plain)
    };
}

export async function loadRemembered(): Promise<RememberedSecret[]> {
    if (!vaultAvailable()) {
        return [];
    }
    try {
        return await withDb(async (db) => {
            const stored = await requestResult<StoredEntry[]>(
                db.transaction(ENTRIES).objectStore(ENTRIES).getAll()
            );
            if (stored.length === 0) {
                return [];
            }
            const key = await requestResult<CryptoKey | undefined>(
                db.transaction(KEYS).objectStore(KEYS).get(KEY_ID)
            );
            const result: RememberedSecret[] = [];
            const broken: string[] = [];
            for (const item of stored) {
                try {
                    if (!key) {
                        throw new Error("No key");
                    }
                    result.push(await decrypt(key, item));
                } catch {
                    broken.push(item.nodeId);
                }
            }
            if (broken.length > 0) {
                const tx = db.transaction(ENTRIES, "readwrite");
                for (const nodeId of broken) {
                    tx.objectStore(ENTRIES).delete(nodeId);
                }
                await transactionDone(tx);
            }
            return result;
        });
    } catch {
        return [];
    }
}

export async function forgetRemembered(nodeId: string): Promise<void> {
    if (!vaultAvailable()) {
        return;
    }
    await withDb(async (db) => {
        const tx = db.transaction(ENTRIES, "readwrite");
        tx.objectStore(ENTRIES).delete(nodeId);
        await transactionDone(tx);
    });
}

export async function forgetAllRemembered(): Promise<void> {
    if (typeof indexedDB === "undefined") {
        return;
    }
    await new Promise<void>((resolve, reject) => {
        const req = indexedDB.deleteDatabase(DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
        // A blocked delete still completes when the open connections close.
    });
}
