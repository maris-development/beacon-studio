<script lang="ts">
    import { onMount, tick } from "svelte";
    import { get } from "svelte/store";
    import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
    import BotIcon from "@lucide/svelte/icons/bot";
    import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
    import DownloadIcon from "@lucide/svelte/icons/download";
    import CircleHelpIcon from "@lucide/svelte/icons/circle-help";
    import HistoryIcon from "@lucide/svelte/icons/history";
    import SettingsIcon from "@lucide/svelte/icons/settings";
    import SquarePenIcon from "@lucide/svelte/icons/square-pen";
    import Button from "@/components/buttons/Button.svelte";
    import { saveBlob } from "@/components/sql-editor/save-blob";
    import { activePageId } from "../host/studio-host";
    import { assistantT } from "../i18n";
    import { assistantChat, restoreTabChat } from "../state/chat.svelte";
    import { exportFileName, exportJson } from "../state/chat-history";
    import type { AssistantView } from "../state/panel-state";
    import { assistantConfig } from "../state/provider-config";
    import { assistantWindow } from "../state/panel-state";
    import AssistantSettings from "./AssistantSettings.svelte";
    import ChatView from "./ChatView.svelte";
    import ConnectionHelp from "./ConnectionHelp.svelte";
    import HistoryView from "./HistoryView.svelte";

    let launcher: HTMLButtonElement | null = $state(null);

    let panel: HTMLDivElement | null = $state(null);

    let helpOpen = $state(false);

    async function openWindow() {
        let view = get(assistantWindow).view;
        if (get(assistantConfig).model.trim() === "") {
            view = "settings";
        }
        const firstOpen = !get(assistantWindow).helpSeen;
        assistantWindow.update((state) => ({ ...state, open: true, view, helpSeen: true }));
        await tick();
        if (firstOpen) {
            helpOpen = true;
        } else {
            focusChat(true);
        }
    }

    // The window owns the focus of the chat field.
    function focusChat(fallbackToPanel = false) {
        const field = panel?.querySelector("textarea");
        if (field) {
            field.focus();
        } else if (fallbackToPanel) {
            panel?.focus();
        }
    }

    async function collapse() {
        assistantWindow.update((state) => ({ ...state, open: false }));
        await tick();
        launcher?.focus();
    }

    function setView(view: AssistantView) {
        assistantWindow.update((state) => ({ ...state, view }));
    }

    onMount(() => {
        void restoreTabChat();
    });

    function exportChat() {
        const record = assistantChat.toRecord();
        if (!record) {
            return;
        }
        const now = new Date();
        const blob = new Blob([exportJson(record, now)], { type: "application/json" });
        saveBlob(blob, exportFileName(record, now));
    }

    async function back() {
        setView("chat");
        await tick();
        focusChat();
    }

    async function newChat() {
        assistantChat.clear();
        // Without a model the settings stay open, as the back button does.
        if ($assistantConfig.model.trim() !== "") {
            await back();
        }
    }

    // A working connection returns to the chat. The focus moves only when it was in the panel.
    async function onConnected() {
        const hadFocus = panel?.contains(document.activeElement) ?? false;
        setView("chat");
        if (hadFocus) {
            await tick();
            focusChat();
        }
    }

    function onKeydown(event: KeyboardEvent) {
        if (event.key === "Escape" && !event.defaultPrevented) {
            event.stopPropagation();
            void collapse();
        }
    }
</script>

<div
    class="assistant-window"
    class:is-open={$assistantWindow.open}
    class:on-map={activePageId() === "map"}
>
    {#if $assistantWindow.open}
        <div
            class="panel"
            bind:this={panel}
            role="dialog"
            aria-modal="false"
            tabindex="-1"
            aria-label={$assistantT("window.title")}
            onkeydown={onKeydown}
        >
            <header>
                <div class="heading">
                    {#if $assistantWindow.view !== "chat"}
                        <Button
                            variant="ghost"
                            size="icon"
                            title={$assistantT("window.back")}
                            aria-label={$assistantT("window.back")}
                            disabled={$assistantConfig.model.trim() === ""}
                            onclick={back}
                        >
                            <ArrowLeftIcon size={16} />
                        </Button>
                    {/if}
                    <div class="titles">
                        <span class="title">{$assistantT("window.title")}</span>
                        <span class="model">
                            {#if $assistantConfig.model.trim() === ""}
                                {$assistantT("window.noModel")}
                            {:else}
                                {$assistantConfig.model}
                            {/if}
                        </span>
                    </div>
                </div>
                <div class="actions">
                    <Button
                        variant="ghost"
                        size="icon"
                        title={$assistantT("window.export")}
                        aria-label={$assistantT("window.export")}
                        disabled={assistantChat.messages.length === 0}
                        onclick={exportChat}
                    >
                        <DownloadIcon size={16} />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        title={$assistantT("window.history")}
                        aria-label={$assistantT("window.history")}
                        onclick={() => setView("history")}
                    >
                        <HistoryIcon size={16} />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        title={$assistantT("window.help")}
                        aria-label={$assistantT("window.help")}
                        onclick={() => (helpOpen = true)}
                    >
                        <CircleHelpIcon size={16} />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        title={$assistantT("window.settings")}
                        aria-label={$assistantT("window.settings")}
                        onclick={() => setView("settings")}
                    >
                        <SettingsIcon size={16} />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        title={$assistantT("window.newChat")}
                        aria-label={$assistantT("window.newChat")}
                        onclick={newChat}
                    >
                        <SquarePenIcon size={16} />
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon"
                        title={$assistantT("window.collapse")}
                        aria-label={$assistantT("window.collapse")}
                        onclick={collapse}
                    >
                        <ChevronDownIcon size={16} />
                    </Button>
                </div>
            </header>
            <div class="body">
                {#if $assistantWindow.view === "chat"}
                    <ChatView />
                {:else if $assistantWindow.view === "settings"}
                    <AssistantSettings {onConnected} onHelp={() => (helpOpen = true)} />
                {:else}
                    <HistoryView onOpened={back} />
                {/if}
            </div>
        </div>
    {:else}
        <button
            bind:this={launcher}
            type="button"
            class="launcher"
            aria-label={$assistantT("window.open")}
            title={$assistantT("window.open")}
            aria-expanded="false"
            onclick={openWindow}
        >
            <BotIcon size={24} />
            {#if assistantChat.busy || assistantChat.waitingApproval}
                <span class="dot"></span>
            {/if}
        </button>
    {/if}
</div>

<ConnectionHelp bind:open={helpOpen} />

<style lang="scss">
    $width: 400px;
    $height: 560px;

    .assistant-window {
        --assistant-offset-bottom: 16px;

        position: fixed;
        right: 16px;
        bottom: var(--assistant-offset-bottom, 16px);
        z-index: 45;

        &.on-map {
            --assistant-offset-bottom: 48px;
        }
    }

    .launcher {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 3.25rem;
        height: 3.25rem;
        border: 1px solid var(--card-border);
        border-radius: 50%;
        background: var(--primary);
        color: var(--primary-foreground);
        box-shadow: 0 4px 12px rgb(0 0 0 / 25%);
        cursor: pointer;

        &:focus-visible {
            outline: 2px solid var(--focus-ring);
            outline-offset: 2px;
        }

        .dot {
            position: absolute;
            top: 0.25rem;
            right: 0.25rem;
            width: 0.75rem;
            height: 0.75rem;
            border: 2px solid var(--primary);
            border-radius: 50%;
            background: var(--primary-foreground);
        }
    }

    .panel {
        display: flex;
        flex-direction: column;
        width: min($width, calc(100vw - 32px));
        height: min($height, calc(100vh - 32px));
        height: min($height, calc(100dvh - 32px));
        border: 1px solid var(--card-border);
        border-radius: var(--card-radius);
        background: var(--card);
        color: var(--card-foreground);
        box-shadow: 0 8px 24px rgb(0 0 0 / 30%);
        overflow: hidden;
    }

    header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.5rem 0.75rem;
        border-bottom: 1px solid var(--border);
    }

    .heading {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        min-width: 0;
    }

    .titles {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }

    .title {
        font-size: var(--font-size-md);
        font-weight: 600;
    }

    .model {
        overflow: hidden;
        font-size: var(--font-size-xs);
        color: var(--muted-foreground);
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .actions {
        display: flex;
        flex-shrink: 0;
        gap: 0.25rem;
    }

    .body {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-height: 0;
    }

    @media (max-width: 767px) {
        .assistant-window.is-open {
            right: 0;
            bottom: 0;
            left: 0;
        }

        .panel {
            width: 100%;
            height: min($height, 80vh);
            border-right: 0;
            border-bottom: 0;
            border-left: 0;
            border-radius: var(--card-radius) var(--card-radius) 0 0;
        }
    }
</style>
