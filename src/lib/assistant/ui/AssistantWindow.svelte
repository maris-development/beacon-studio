<script lang="ts">
    import { tick } from "svelte";
    import { get } from "svelte/store";
    import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
    import BotIcon from "@lucide/svelte/icons/bot";
    import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
    import SettingsIcon from "@lucide/svelte/icons/settings";
    import SquarePenIcon from "@lucide/svelte/icons/square-pen";
    import Button from "@/components/buttons/Button.svelte";
    import { assistantT } from "../i18n";
    import { assistantChat } from "../state/chat.svelte";
    import { assistantConfig } from "../state/config";
    import { assistantWindow } from "../state/window";
    import AssistantSettings from "./AssistantSettings.svelte";
    import ChatView from "./ChatView.svelte";

    let launcher: HTMLButtonElement | null = $state(null);

    let panel: HTMLDivElement | null = $state(null);

    async function openWindow() {
        let view = get(assistantWindow).view;
        if (get(assistantConfig).model.trim() === "") {
            view = "settings";
        }
        assistantWindow.set({ open: true, view });
        await tick();
        const field = panel?.querySelector("textarea");
        (field ?? panel)?.focus();
    }

    async function collapse() {
        assistantWindow.update((state) => ({ ...state, open: false }));
        await tick();
        launcher?.focus();
    }

    function setView(view: "chat" | "settings") {
        assistantWindow.update((state) => ({ ...state, view }));
    }

    let previousView: "chat" | "settings" | null = null;

    // Focus the input when the view returns to chat, unless focus sits elsewhere on the page.
    $effect(() => {
        const view = $assistantWindow.view;
        const wasSettings = previousView === "settings";
        previousView = view;
        if (view !== "chat" || !wasSettings) {
            return;
        }
        void tick().then(() => {
            const active = document.activeElement;
            if (active && active !== document.body && !panel?.contains(active)) {
                return;
            }
            panel?.querySelector("textarea")?.focus();
        });
    });

    function onKeydown(event: KeyboardEvent) {
        if (event.key === "Escape" && !event.defaultPrevented) {
            event.stopPropagation();
            void collapse();
        }
    }
</script>

<div class="assistant-window" class:is-open={$assistantWindow.open}>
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
                    {#if $assistantWindow.view === "settings"}
                        <Button
                            variant="ghost"
                            size="icon"
                            title={$assistantT("window.back")}
                            aria-label={$assistantT("window.back")}
                            disabled={$assistantConfig.model.trim() === ""}
                            onclick={() => setView("chat")}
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
                        onclick={() => assistantChat.clear()}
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
                {:else}
                    <AssistantSettings />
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
            {#if assistantChat.busy}
                <span class="dot"></span>
            {/if}
        </button>
    {/if}
</div>

<style lang="scss">
    $width: 400px;
    $height: 560px;

    .assistant-window {
        --assistant-offset-bottom: 16px;

        position: fixed;
        right: 16px;
        bottom: var(--assistant-offset-bottom, 16px);
        z-index: 45;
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
