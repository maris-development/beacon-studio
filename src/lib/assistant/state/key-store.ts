// The token goes only to the configured origin. No function here logs or puts it in an error.

const SESSION_KEY = "beacon-studio.assistant-token";
const DB_NAME = "beacon-studio.assistant-vault";
const DB_VERSION = 1;
const STORE = "vault";
const KEY_ID = "device";
const ENTRY_ID = "token";
const BOUND = new TextEncoder().encode("beacon-studio.assistant-token");

type TokenRecord = { origin: string; token: string };

type StoredEntry = { iv: Uint8Array; ciphertext: ArrayBuffer };

function originOf(baseUrl: string): string | null {
    try {
        const url = new URL(baseUrl.trim());
        // Other schemes give the origin "null", which would match every such URL.
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return null;
        }
        return url.origin;
    } catch {
        return null;
    }
}

// Every vault change runs in this chain, so a later clear always wins over an earlier save.
let queue: Promise<unknown> = Promise.resolve();

function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
}

// A clear raises the counter, so a restore that started earlier can tell.
let clearCount = 0;

function vaultAvailable(): boolean {
    return typeof indexedDB !== "undefined" && !!globalThis.crypto?.subtle;
}

function readSession(): TokenRecord | null {
    try {
        const text = sessionStorage.getItem(SESSION_KEY);
        if (!text) {
            return null;
        }
        const data: unknown = JSON.parse(text);
        if (typeof data !== "object" || data === null) {
            return null;
        }
        const { origin, token } = data as Record<string, unknown>;
        if (typeof origin === "string" && typeof token === "string") {
            return { origin, token };
        }
    } catch {
        // An unreadable entry counts as no token.
    }
    return null;
}

function writeSession(record: TokenRecord): void {
    try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(record));
    } catch {
        // Storage can be blocked. The token then lasts for no session.
    }
}

function removeSession(): void {
    try {
        sessionStorage.removeItem(SESSION_KEY);
    } catch {
        // Nothing to remove when storage is blocked.
    }
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function done(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

function openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            for (const name of Array.from(db.objectStoreNames)) {
                db.deleteObjectStore(name);
            }
            db.createObjectStore(STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error("Vault database is blocked"));
    });
}

async function withDb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await openDb();
    try {
        return await fn(db);
    } finally {
        db.close();
    }
}

async function getOrCreateKey(db: IDBDatabase): Promise<CryptoKey> {
    const existing = await wrap<CryptoKey | undefined>(
        db.transaction(STORE).objectStore(STORE).get(KEY_ID)
    );
    if (existing) {
        return existing;
    }
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt"
    ]);
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(key, KEY_ID);
    await done(tx);
    return key;
}

async function saveRemembered(record: TokenRecord): Promise<void> {
    await withDb(async (db) => {
        const key = await getOrCreateKey(db);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: BOUND as BufferSource },
            key,
            new TextEncoder().encode(JSON.stringify(record))
        );
        const tx = db.transaction(STORE, "readwrite");
        const entry: StoredEntry = { iv, ciphertext };
        tx.objectStore(STORE).put(entry, ENTRY_ID);
        await done(tx);
    });
}

async function loadRemembered(): Promise<TokenRecord | null> {
    try {
        return await withDb(async (db) => {
            const tx = db.transaction(STORE);
            const store = tx.objectStore(STORE);
            const [entry, key] = await Promise.all([
                wrap<StoredEntry | undefined>(store.get(ENTRY_ID)),
                wrap<CryptoKey | undefined>(store.get(KEY_ID))
            ]);
            if (!entry || !key) {
                return null;
            }
            try {
                const plain = await crypto.subtle.decrypt(
                    {
                        name: "AES-GCM",
                        iv: entry.iv as BufferSource,
                        additionalData: BOUND as BufferSource
                    },
                    key,
                    entry.ciphertext
                );
                const data: unknown = JSON.parse(new TextDecoder().decode(plain));
                const { origin, token } = (data ?? {}) as Record<string, unknown>;
                if (typeof origin === "string" && typeof token === "string") {
                    return { origin, token };
                }
            } catch {
                // An entry that does not decrypt is dropped below.
            }
            const drop = db.transaction(STORE, "readwrite");
            drop.objectStore(STORE).delete(ENTRY_ID);
            await done(drop);
            return null;
        });
    } catch {
        return null;
    }
}

async function forgetNow(): Promise<void> {
    if (!vaultAvailable()) {
        return;
    }
    try {
        await withDb(async (db) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.objectStore(STORE).delete(ENTRY_ID);
            await done(tx);
        });
    } catch {
        // A failed delete leaves the vault as it was.
    }
}

export function getToken(baseUrl: string): string | null {
    const origin = originOf(baseUrl);
    if (origin === null) {
        return null;
    }
    const record = readSession();
    if (record === null || record.origin !== origin) {
        return null;
    }
    return record.token;
}

export async function setToken(baseUrl: string, token: string, remember: boolean): Promise<void> {
    const origin = originOf(baseUrl);
    if (origin === null) {
        throw new Error("The base URL is not valid");
    }
    const value = token.trim();
    if (value === "") {
        await clearToken();
        return;
    }
    const record: TokenRecord = { origin, token: value };
    writeSession(record);
    if (!remember) {
        await serial(forgetNow);
        return;
    }
    if (vaultAvailable()) {
        await serial(async () => {
            try {
                await saveRemembered(record);
            } catch {
                // The session copy stays. An older entry must not outlive this save.
                await forgetNow();
            }
        });
    }
}

export async function clearToken(): Promise<void> {
    clearCount++;
    removeSession();
    await serial(forgetNow);
}

export async function restoreToken(): Promise<void> {
    if (readSession() !== null || !vaultAvailable()) {
        return;
    }
    const startCount = clearCount;
    await serial(async () => {
        if (readSession() !== null || clearCount !== startCount) {
            return;
        }
        const record = await loadRemembered();
        if (record !== null && readSession() === null && clearCount === startCount) {
            writeSession(record);
        }
    });
}

export async function isRemembered(): Promise<boolean> {
    if (!vaultAvailable()) {
        return false;
    }
    return await serial(async () => {
        try {
            return await withDb(async (db) => {
                const count = await wrap<number>(
                    db.transaction(STORE).objectStore(STORE).count(ENTRY_ID)
                );
                return count > 0;
            });
        } catch {
            return false;
        }
    });
}
