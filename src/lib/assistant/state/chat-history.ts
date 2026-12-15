import { writable, type Readable } from "svelte/store";
import { requestResult, transactionDone, withVaultDb, type VaultSpec } from "@/util/idb-vault";
import { slugify } from "@/utils";
import type { ChatMessage } from "../core/chat-protocol";
import type { ChatTarget } from "../core/chat-target";
import type { HostNode } from "../core/host-api";
import type { DisplayMessage, ToolRow } from "./chat.svelte";

export interface ChatRecord {
    format: 1;
    id: string;
    /** `ASSISTANT_VERSION` at the last save. */
    assistantVersion: number;
    title: string;
    /** The node at the first send. */
    node: HostNode | null;
    createdAt: number;
    /** The last save. The lists show this date. */
    updatedAt: number;
    /** The sort key of the lists and of the 50-chat rule. */
    listedAt: number;
    archived: boolean;
    target: ChatTarget | null;
    messages: DisplayMessage[];
    /** What the model gets, without the system message. */
    transcript: ChatMessage[];
}

export type ChatHeader = Pick<
    ChatRecord,
    | "id"
    | "title"
    | "node"
    | "createdAt"
    | "updatedAt"
    | "listedAt"
    | "archived"
    | "assistantVersion"
>;

/** The chat of this tab, for a reload. */
export interface TabEntry {
    id: string;
    continued: boolean;
    targetPending: boolean;
}

export const HISTORY_LIMIT = 50;

const CHATS = "chats";
// The lists and the 50-chat rule read only these small headers, never the transcripts.
const HEADERS = "headers";
// Stays at version 1: a higher version deletes every store (`withVaultDb`).
const SPEC: VaultSpec = {
    name: "beacon-studio.assistant-chats",
    version: 1,
    stores: { [CHATS]: { keyPath: "id" }, [HEADERS]: { keyPath: "id" } }
};
const MESSAGE_STATES = ["done", "streaming", "stopped", "failed"];
const ROW_STATES = ["running", "done", "failed"];
const APPROVAL_STATES = ["waiting", "approved", "denied"];
const CHAT_ROLES = ["system", "user", "assistant", "tool"];
const TAB_KEY = "beacon-studio.assistant-chat";

const changes = writable(0);
/** Goes up after each write, so a list view can read again. */
export const historyChanged: Readable<number> = { subscribe: changes.subscribe };

/** The chat store needs only IndexedDB, not the crypto of the vaults. */
export function historyAvailable(): boolean {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nodeOf(value: unknown): HostNode | null {
    if (isObject(value) && typeof value.name === "string" && typeof value.url === "string") {
        return { name: value.name, url: value.url };
    }
    return null;
}

function targetOf(value: unknown): ChatTarget | null {
    if (!isObject(value) || typeof value.blockId !== "string") {
        return null;
    }
    const node = nodeOf(value.node);
    if (!node) {
        return null;
    }
    if (value.mode === "builder" && typeof value.table === "string") {
        return { blockId: value.blockId, node, mode: "builder", table: value.table };
    }
    if (value.mode === "sql") {
        return { blockId: value.blockId, node, mode: "sql" };
    }
    return null;
}

function isText(value: unknown): value is string {
    return typeof value === "string";
}

function toolRowOf(raw: unknown): ToolRow | null {
    if (!isObject(raw) || !isText(raw.id) || !isText(raw.name) || !isText(raw.args)) {
        return null;
    }
    if (!ROW_STATES.includes(raw.state as string)) {
        return null;
    }
    let approval: ToolRow["approval"] = null;
    const rawApproval = raw.approval;
    if (
        isObject(rawApproval) &&
        isObject(rawApproval.request) &&
        APPROVAL_STATES.includes(rawApproval.state as string)
    ) {
        approval = rawApproval as unknown as ToolRow["approval"];
    }
    let error: string | null = null;
    if (isText(raw.error)) {
        error = raw.error;
    }
    return {
        id: raw.id,
        name: raw.name,
        args: raw.args,
        state: raw.state as ToolRow["state"],
        error,
        approval
    };
}

// A message that the chat view cannot show is dropped, so one bad message never hides a chat.
function messageOf(raw: unknown): DisplayMessage | null {
    if (!isObject(raw) || !isText(raw.id) || !isText(raw.text) || !Array.isArray(raw.tools)) {
        return null;
    }
    if (
        (raw.role !== "user" && raw.role !== "assistant") ||
        !MESSAGE_STATES.includes(raw.state as string)
    ) {
        return null;
    }
    let error: DisplayMessage["error"] = null;
    if (isObject(raw.error) && (isText(raw.error.key) || isText(raw.error.text))) {
        error = raw.error as DisplayMessage["error"];
    }
    let notice: DisplayMessage["notice"] = null;
    if (isText(raw.notice)) {
        notice = raw.notice as DisplayMessage["notice"];
    }
    let noticeValues: DisplayMessage["noticeValues"] = null;
    if (isObject(raw.noticeValues) && typeof raw.noticeValues.count === "number") {
        noticeValues = { count: raw.noticeValues.count };
    }
    return {
        id: raw.id,
        role: raw.role,
        text: raw.text,
        state: raw.state as DisplayMessage["state"],
        error,
        tools: raw.tools.flatMap((row) => toolRowOf(row) ?? []),
        notice,
        noticeValues
    };
}

// The provider refuses a broken transcript, so one bad item rejects the whole record.
function isChatMessage(raw: unknown): boolean {
    return isObject(raw) && CHAT_ROLES.includes(raw.role as string) && isText(raw.content);
}

function isDate(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

/** A safe read of a stored header. Null when a required field is missing. */
function normalizeHeader(raw: unknown): ChatHeader | null {
    if (!isObject(raw) || !isText(raw.id) || !isText(raw.title)) {
        return null;
    }
    if (!isDate(raw.createdAt) || !isDate(raw.updatedAt) || !isDate(raw.listedAt)) {
        return null;
    }
    let version = 0;
    if (typeof raw.assistantVersion === "number") {
        version = raw.assistantVersion;
    }
    return {
        id: raw.id,
        title: raw.title,
        node: nodeOf(raw.node),
        createdAt: raw.createdAt,
        updatedAt: raw.updatedAt,
        listedAt: raw.listedAt,
        archived: raw.archived === true,
        assistantVersion: version
    };
}

/** A safe read of a stored record. Null when a required field is missing. */
export function normalizeRecord(raw: unknown): ChatRecord | null {
    if (!isObject(raw) || !Array.isArray(raw.messages) || !Array.isArray(raw.transcript)) {
        return null;
    }
    let title = "";
    if (isText(raw.title)) {
        title = raw.title;
    }
    const header = normalizeHeader({ ...raw, title });
    if (!header || !raw.transcript.every(isChatMessage)) {
        return null;
    }
    return {
        format: 1,
        ...header,
        target: targetOf(raw.target),
        messages: raw.messages.flatMap((message) => messageOf(message) ?? []),
        transcript: raw.transcript as ChatMessage[]
    };
}

function headerOf(record: ChatRecord): ChatHeader {
    return {
        id: record.id,
        title: record.title,
        node: record.node,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        listedAt: record.listedAt,
        archived: record.archived,
        assistantVersion: record.assistantVersion
    };
}

function readHeaders(store: IDBObjectStore): Promise<ChatHeader[]> {
    return requestResult(store.getAll()).then((rows) =>
        rows.flatMap((row) => normalizeHeader(row) ?? [])
    );
}

function newestFirst(a: ChatHeader, b: ChatHeader): number {
    return b.listedAt - a.listedAt;
}

/** Every chat, newest `listedAt` first, without the messages. Null when the database cannot open. */
export async function list(): Promise<ChatHeader[] | null> {
    if (!historyAvailable()) {
        return [];
    }
    try {
        return await withVaultDb(SPEC, async (db) => {
            const headers = await readHeaders(db.transaction(HEADERS).objectStore(HEADERS));
            return headers.sort(newestFirst);
        });
    } catch {
        return null;
    }
}

/** Null for a missing or unreadable record, and when the database cannot open. */
export async function load(id: string): Promise<ChatRecord | null> {
    if (!historyAvailable()) {
        return null;
    }
    try {
        return await withVaultDb(SPEC, async (db) => {
            const raw = await requestResult(db.transaction(CHATS).objectStore(CHATS).get(id));
            return normalizeRecord(raw);
        });
    } catch {
        return null;
    }
}

// Writes the flag into the header and the record of one chat.
async function putArchived(
    chats: IDBObjectStore,
    headers: IDBObjectStore,
    header: ChatHeader,
    archived: boolean,
    listedAt: number
): Promise<void> {
    headers.put({ ...header, archived, listedAt });
    const record = normalizeRecord(await requestResult(chats.get(header.id)));
    if (record) {
        chats.put({ ...record, archived, listedAt });
    }
}

/**
 * Writes the record with the dates of now, then archives every chat after the 50 newest.
 * `create: false` skips a chat that is no longer in the store: another tab deleted it.
 */
export async function save(record: ChatRecord, options: { create: boolean }): Promise<boolean> {
    if (!historyAvailable()) {
        return false;
    }
    const written = await withVaultDb(SPEC, async (db) => {
        const tx = db.transaction([CHATS, HEADERS], "readwrite");
        const chats = tx.objectStore(CHATS);
        const headers = tx.objectStore(HEADERS);
        if (!options.create) {
            const old = await requestResult(chats.getKey(record.id));
            if (old === undefined) {
                tx.abort();
                return false;
            }
        }
        const now = Date.now();
        const saved = { ...record, updatedAt: now, listedAt: now };
        chats.put(saved);
        headers.put(headerOf(saved));
        const listed = (await readHeaders(headers))
            .filter((item) => !item.archived)
            .sort(newestFirst);
        for (const item of listed.slice(HISTORY_LIMIT)) {
            await putArchived(chats, headers, item, true, item.listedAt);
        }
        await transactionDone(tx);
        return true;
    });
    if (written) {
        changes.update((count) => count + 1);
    }
    return written;
}

/** A restore puts the chat at the top of History, so the 50-chat rule does not archive it again at once. */
export async function setArchived(id: string, archived: boolean): Promise<void> {
    if (!historyAvailable()) {
        return;
    }
    await withVaultDb(SPEC, async (db) => {
        const tx = db.transaction([CHATS, HEADERS], "readwrite");
        const headers = tx.objectStore(HEADERS);
        const header = normalizeHeader(await requestResult(headers.get(id)));
        if (header) {
            let listedAt = header.listedAt;
            if (!archived) {
                listedAt = Date.now();
            }
            await putArchived(tx.objectStore(CHATS), headers, header, archived, listedAt);
        }
        await transactionDone(tx);
    });
    changes.update((count) => count + 1);
}

export async function remove(id: string): Promise<void> {
    if (!historyAvailable()) {
        return;
    }
    await withVaultDb(SPEC, async (db) => {
        const tx = db.transaction([CHATS, HEADERS], "readwrite");
        tx.objectStore(CHATS).delete(id);
        tx.objectStore(HEADERS).delete(id);
        await transactionDone(tx);
    });
    changes.update((count) => count + 1);
}

export function readTabEntry(): TabEntry | null {
    let raw: unknown = null;
    try {
        raw = JSON.parse(sessionStorage.getItem(TAB_KEY) ?? "null");
    } catch {
        return null;
    }
    if (!isObject(raw) || typeof raw.id !== "string") {
        return null;
    }
    return {
        id: raw.id,
        continued: raw.continued === true,
        targetPending: raw.targetPending === true
    };
}

/** Null removes the entry. */
export function writeTabEntry(entry: TabEntry | null): void {
    if (entry) {
        sessionStorage.setItem(TAB_KEY, JSON.stringify(entry));
    } else {
        sessionStorage.removeItem(TAB_KEY);
    }
}

/** The record as a JSON file, without the archive flag. */
export function exportJson(record: ChatRecord, now: Date): string {
    const copy: Partial<ChatRecord> = { ...record };
    delete copy.archived;
    return JSON.stringify({ ...copy, exportedAt: now.toISOString() }, null, 4);
}

export function exportFileName(record: ChatRecord, now: Date): string {
    const day = now.toISOString().slice(0, 10);
    const slug = slugify(record.title, 40);
    if (slug === "") {
        return `assistant-chat-${day}.json`;
    }
    return `assistant-chat-${day}-${slug}.json`;
}
