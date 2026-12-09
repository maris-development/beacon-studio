import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { get } from "svelte/store";
import type { ChatRecord } from "../chat-history";

const DB_NAME = "beacon-studio.assistant-chats";

async function load() {
    vi.resetModules();
    return await import("../chat-history");
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function openRaw(): Promise<IDBDatabase> {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
        open.result.createObjectStore("chats", { keyPath: "id" });
        open.result.createObjectStore("headers", { keyPath: "id" });
    };
    return request(open);
}

// Writes a raw value past the normalize of the store.
async function putRaw(value: unknown, store = "chats"): Promise<void> {
    const db = await openRaw();
    try {
        await request(db.transaction(store, "readwrite").objectStore(store).put(value));
    } finally {
        db.close();
    }
}

async function readRaw(store: string): Promise<unknown[]> {
    const db = await openRaw();
    try {
        return await request(db.transaction(store).objectStore(store).getAll());
    } finally {
        db.close();
    }
}

function record(id: string, overrides: Partial<ChatRecord> = {}): ChatRecord {
    return {
        format: 1,
        id,
        assistantVersion: 1,
        title: `Chat ${id}`,
        node: { name: "IHM", url: "https://ihm.test" },
        createdAt: 1000,
        updatedAt: 1000,
        listedAt: 1000,
        archived: false,
        target: null,
        messages: [],
        transcript: [{ role: "user", content: "q" }],
        ...overrides
    };
}

describe("chat-history", () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.stubGlobal("indexedDB", new IDBFactory());
        // fake-indexeddb runs on timers, so only the clock is fake.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("saves and loads a record, with the dates of the save", async () => {
        const store = await load();
        expect(await store.save(record("a"), { create: true })).toBe(true);
        const loaded = await store.load("a");
        const now = Date.now();
        expect(loaded).toEqual({ ...record("a"), updatedAt: now, listedAt: now });
    });

    it("lists headers without messages, newest first", async () => {
        const store = await load();
        await store.save(record("a"), { create: true });
        vi.setSystemTime(Date.now() + 1000);
        await store.save(record("b"), { create: true });
        const headers = await store.list();
        expect(headers.map((header) => header.id)).toEqual(["b", "a"]);
        expect(headers[0]).not.toHaveProperty("messages");
        expect(headers[0]).not.toHaveProperty("transcript");
    });

    it("moves a chat past the 50 newest to Archive and keeps it", async () => {
        const store = await load();
        for (let index = 0; index < 51; index += 1) {
            vi.setSystemTime(Date.now() + 1000);
            await store.save(record(`c${index}`), { create: true });
        }
        const headers = await store.list();
        expect(headers).toHaveLength(51);
        expect(headers.find((header) => header.id === "c0")?.archived).toBe(true);
        expect(headers.filter((header) => !header.archived)).toHaveLength(store.HISTORY_LIMIT);
    });

    it("restores a chat to the top of History and keeps its date", async () => {
        const store = await load();
        await store.save(record("a"), { create: true });
        const saved = Date.now();
        vi.setSystemTime(saved + 5000);
        await store.setArchived("a", true);
        await store.setArchived("a", false);
        const loaded = await store.load("a");
        expect(loaded?.archived).toBe(false);
        expect(loaded?.listedAt).toBe(saved + 5000);
        expect(loaded?.updatedAt).toBe(saved);
    });

    it("keeps a restored chat in History after the next save", async () => {
        const store = await load();
        for (let index = 0; index < 51; index += 1) {
            vi.setSystemTime(Date.now() + 1000);
            await store.save(record(`c${index}`), { create: true });
        }
        vi.setSystemTime(Date.now() + 1000);
        await store.setArchived("c0", false);
        vi.setSystemTime(Date.now() + 1000);
        await store.save(record("c50"), { create: false });
        const headers = await store.list();
        expect(headers.find((header) => header.id === "c0")?.archived).toBe(false);
        expect(headers.find((header) => header.id === "c1")?.archived).toBe(true);
    });

    it("removes a record", async () => {
        const store = await load();
        await store.save(record("a"), { create: true });
        await store.remove("a");
        expect(await store.load("a")).toBeNull();
    });

    it("skips a save of a chat that another tab deleted", async () => {
        const store = await load();
        await store.save(record("a"), { create: true });
        await store.remove("a");
        expect(await store.save(record("a"), { create: false })).toBe(false);
        expect(await store.load("a")).toBeNull();
        expect(await store.save(record("a"), { create: true })).toBe(true);
    });

    it("skips a record that fails the read", async () => {
        await putRaw({ ...record("bad"), transcript: undefined });
        await putRaw({ ...record("bad2"), createdAt: "yesterday" });
        await putRaw({ id: "bad3", title: 5 }, "headers");
        const store = await load();
        expect(await store.load("bad")).toBeNull();
        expect(await store.load("bad2")).toBeNull();
        expect(await store.list()).toEqual([]);
    });

    it("drops a message that fails the read", async () => {
        const good = {
            id: "m1",
            role: "user",
            text: "q",
            state: "done",
            error: null,
            tools: [],
            notice: null,
            noticeValues: null
        };
        await putRaw({
            ...record("a"),
            messages: [good, { ...good, id: 7 }, { ...good, id: "m3", tools: undefined }]
        });
        const store = await load();
        expect((await store.load("a"))?.messages).toEqual([good]);
    });

    it("refuses a transcript item without a role", async () => {
        await putRaw({ ...record("a"), transcript: [{ content: "q" }] });
        const store = await load();
        expect(await store.load("a")).toBeNull();
    });

    it("keeps a small header per chat, so the list reads no messages", async () => {
        const store = await load();
        await store.save(record("a"), { create: true });
        const headers = await readRaw("headers");
        expect(headers).toHaveLength(1);
        expect(headers[0]).not.toHaveProperty("messages");
        expect(headers[0]).not.toHaveProperty("transcript");
        await store.remove("a");
        expect(await readRaw("headers")).toEqual([]);
    });

    it("gives null when the database cannot open", async () => {
        vi.stubGlobal("indexedDB", {
            open: () => {
                throw new Error("blocked");
            }
        });
        const store = await load();
        expect(await store.list()).toBeNull();
        expect(await store.load("a")).toBeNull();
    });

    it("reads a record without a target field as no target", async () => {
        const raw: Record<string, unknown> = { ...record("a") };
        delete raw.target;
        await putRaw(raw);
        const store = await load();
        expect((await store.load("a"))?.target).toBeNull();
    });

    it("counts each write in historyChanged", async () => {
        const store = await load();
        const start = get(store.historyChanged);
        await store.save(record("a"), { create: true });
        await store.setArchived("a", true);
        await store.remove("a");
        expect(get(store.historyChanged)).toBe(start + 3);
    });

    it("does nothing without IndexedDB", async () => {
        vi.stubGlobal("indexedDB", undefined);
        const store = await load();
        expect(store.historyAvailable()).toBe(false);
        expect(await store.list()).toEqual([]);
        expect(await store.load("a")).toBeNull();
        expect(await store.save(record("a"), { create: true })).toBe(false);
        await store.setArchived("a", true);
        await store.remove("a");
    });

    it("keeps the chat of the tab in sessionStorage", async () => {
        const store = await load();
        store.writeTabEntry({ id: "a", continued: true, targetPending: true });
        expect(store.readTabEntry()).toEqual({ id: "a", continued: true, targetPending: true });
        store.writeTabEntry(null);
        expect(store.readTabEntry()).toBeNull();
        sessionStorage.setItem("beacon-studio.assistant-chat", "{not json");
        expect(store.readTabEntry()).toBeNull();
    });

    it("names the export file by date and title", async () => {
        const store = await load();
        const now = new Date("2026-12-09T10:00:00Z");
        expect(store.exportFileName(record("a", { title: "Temp in the North Sea!" }), now)).toBe(
            "assistant-chat-2026-12-09-temp-in-the-north-sea.json"
        );
        expect(store.exportFileName(record("a", { title: "???" }), now)).toBe(
            "assistant-chat-2026-12-09.json"
        );
    });

    it("exports the record without archived, with exportedAt", async () => {
        const store = await load();
        const now = new Date("2026-12-09T10:00:00Z");
        const text = store.exportJson(record("a", { archived: true }), now);
        const parsed = JSON.parse(text);
        expect(parsed).not.toHaveProperty("archived");
        expect(parsed.exportedAt).toBe("2026-12-09T10:00:00.000Z");
        expect(parsed.id).toBe("a");
        expect(text).toContain('\n    "id"');
    });
});
