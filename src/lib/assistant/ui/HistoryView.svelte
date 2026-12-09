<script lang="ts">
    import { onMount } from "svelte";
    import ArchiveIcon from "@lucide/svelte/icons/archive";
    import ArchiveRestoreIcon from "@lucide/svelte/icons/archive-restore";
    import DownloadIcon from "@lucide/svelte/icons/download";
    import MessageSquareIcon from "@lucide/svelte/icons/message-square";
    import Trash2Icon from "@lucide/svelte/icons/trash-2";
    import Button from "@/components/buttons/Button.svelte";
    import { saveBlob } from "@/components/sql-editor/save-blob";
    import { formatDate } from "@/i18n";
    import { askConfirm } from "@/stores/confirm";
    import { assistantT, assistantTranslate } from "../i18n";
    import { assistantChat } from "../state/chat.svelte";
    import {
        exportFileName,
        exportJson,
        historyAvailable,
        historyChanged,
        list,
        load,
        remove,
        setArchived,
        type ChatHeader
    } from "../state/chat-history";

    interface Props {
        /** The window switches to the chat view. */
        onOpened: () => void;
    }

    let { onOpened }: Props = $props();

    let showArchive = $state(false);
    let headers = $state<ChatHeader[]>([]);
    let available = $state(historyAvailable());

    const shown = $derived(headers.filter((header) => header.archived === showArchive));

    // A browser can hold IndexedDB and still refuse to open it.
    async function reload() {
        const result = await list();
        if (result) {
            headers = result;
        } else {
            available = false;
        }
    }

    onMount(() => historyChanged.subscribe(() => void reload()));

    async function open(id: string) {
        const record = await load(id);
        if (!record) {
            return;
        }
        assistantChat.open(record, { continued: true });
        onOpened();
    }

    async function archive(id: string, archived: boolean) {
        await setArchived(id, archived);
        if (id === assistantChat.chatId) {
            assistantChat.markArchived(archived);
        }
    }

    async function exportChat(id: string) {
        const record = await load(id);
        if (!record) {
            return;
        }
        const now = new Date();
        const blob = new Blob([exportJson(record, now)], { type: "application/json" });
        saveBlob(blob, exportFileName(record, now));
    }

    async function deleteChat(header: ChatHeader) {
        const goAhead = await askConfirm({
            title: assistantTranslate("history.deleteTitle"),
            message: assistantTranslate("history.deleteMessage", { title: header.title }),
            confirmLabel: assistantTranslate("history.delete"),
            destructive: true
        });
        if (!goAhead) {
            return;
        }
        await remove(header.id);
        if (header.id === assistantChat.chatId) {
            assistantChat.clear();
        }
    }
</script>

<div class="history">
    {#if !available}
        <p class="empty">{$assistantT("history.unavailable")}</p>
    {:else}
        <div class="tabs" role="tablist">
            <Button
                variant={showArchive ? "ghost" : "secondary"}
                size="sm"
                role="tab"
                aria-selected={!showArchive}
                onclick={() => (showArchive = false)}
            >
                {$assistantT("history.tabHistory")}
            </Button>
            <Button
                variant={showArchive ? "secondary" : "ghost"}
                size="sm"
                role="tab"
                aria-selected={showArchive}
                onclick={() => (showArchive = true)}
            >
                {$assistantT("history.tabArchive")}
            </Button>
        </div>
        {#if shown.length === 0}
            <p class="empty">
                {#if showArchive}
                    {$assistantT("history.archiveEmpty")}
                {:else}
                    {$assistantT("history.empty")}
                {/if}
            </p>
        {:else}
            <ul class="list">
                {#each shown as header (header.id)}
                    <li class:current={header.id === assistantChat.chatId}>
                        <button type="button" class="entry" onclick={() => open(header.id)}>
                            <span class="title">{header.title}</span>
                            <span class="meta">
                                {$formatDate(new Date(header.updatedAt), { format: "medium" })}
                                {#if header.node}
                                    · {header.node.name}
                                {/if}
                            </span>
                        </button>
                        <div class="actions">
                            <Button
                                variant="ghost"
                                size="icon"
                                title={$assistantT("history.open")}
                                aria-label={$assistantT("history.open")}
                                onclick={() => open(header.id)}
                            >
                                <MessageSquareIcon size={14} />
                            </Button>
                            {#if showArchive}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    title={$assistantT("history.restore")}
                                    aria-label={$assistantT("history.restore")}
                                    onclick={() => archive(header.id, false)}
                                >
                                    <ArchiveRestoreIcon size={14} />
                                </Button>
                            {:else}
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    title={$assistantT("history.archive")}
                                    aria-label={$assistantT("history.archive")}
                                    onclick={() => archive(header.id, true)}
                                >
                                    <ArchiveIcon size={14} />
                                </Button>
                            {/if}
                            <Button
                                variant="ghost"
                                size="icon"
                                title={$assistantT("history.export")}
                                aria-label={$assistantT("history.export")}
                                onclick={() => exportChat(header.id)}
                            >
                                <DownloadIcon size={14} />
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                title={$assistantT("history.delete")}
                                aria-label={$assistantT("history.delete")}
                                onclick={() => deleteChat(header)}
                            >
                                <Trash2Icon size={14} />
                            </Button>
                        </div>
                    </li>
                {/each}
            </ul>
        {/if}
    {/if}
</div>

<style lang="scss">
    .history {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-height: 0;
    }

    .tabs {
        display: flex;
        gap: 0.25rem;
        padding: 0.5rem 0.75rem;
        border-bottom: 1px solid var(--border);
    }

    .empty {
        margin: auto;
        padding: 0.75rem;
        font-size: var(--font-size-sm);
        color: var(--muted-foreground);
        text-align: center;
    }

    .list {
        flex: 1;
        min-height: 0;
        margin: 0;
        padding: 0.25rem 0;
        overflow-y: auto;
        list-style: none;

        li {
            display: flex;
            align-items: center;
            gap: 0.25rem;
            padding: 0.25rem 0.75rem;

            &.current {
                background: var(--accent);
            }
        }
    }

    .entry {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        padding: 0.25rem 0;
        border: 0;
        background: none;
        color: inherit;
        text-align: left;
        cursor: pointer;

        &:focus-visible {
            outline: 2px solid var(--focus-ring);
            outline-offset: 2px;
        }
    }

    .title,
    .meta {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .title {
        font-size: var(--font-size-sm);
    }

    .meta {
        font-size: var(--font-size-xs);
        color: var(--muted-foreground);
    }

    .actions {
        display: flex;
        flex-shrink: 0;
    }
</style>
