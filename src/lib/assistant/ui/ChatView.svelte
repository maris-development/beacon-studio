<script lang="ts">
    import { tick } from "svelte";
    import SendIcon from "@lucide/svelte/icons/send";
    import SquareIcon from "@lucide/svelte/icons/square";
    import Button from "@/components/buttons/Button.svelte";
    import { assistantT } from "../i18n";
    import { assistantChat } from "../state/chat.svelte";
    import { setArchived } from "../state/chat-history";
    import ChatMessage from "./ChatMessage.svelte";

    const STICK_DISTANCE = 24;

    let input = $state("");
    let list: HTMLDivElement | undefined = $state();
    let stick = true;

    const canSend = $derived(
        !assistantChat.busy && assistantChat.readOnly === null && input.trim() !== ""
    );

    async function restore() {
        const id = assistantChat.chatId;
        if (!id) {
            return;
        }
        await setArchived(id, false);
        assistantChat.markArchived(false);
    }

    function onScroll() {
        if (!list) {
            return;
        }
        stick = list.scrollHeight - list.scrollTop - list.clientHeight <= STICK_DISTANCE;
    }

    // Track the count and the last text, so a streamed delta also scrolls.
    $effect(() => {
        const last = assistantChat.messages[assistantChat.messages.length - 1];
        void last?.text;
        if (assistantChat.messages.length === 0) {
            stick = true;
        }
        if (!stick) {
            return;
        }
        tick().then(() => {
            if (list) {
                list.scrollTop = list.scrollHeight;
            }
        });
    });

    function submit() {
        if (!canSend) {
            return;
        }
        const text = input;
        input = "";
        stick = true;
        void assistantChat.send(text);
    }

    function onKeydown(event: KeyboardEvent) {
        if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.isComposing &&
            event.keyCode !== 229
        ) {
            event.preventDefault();
            submit();
        }
    }
</script>

<div class="chat">
    <div
        class="list"
        bind:this={list}
        onscroll={onScroll}
        aria-live="polite"
        aria-busy={assistantChat.busy}
    >
        {#if assistantChat.messages.length === 0}
            <p class="warning">{$assistantT("chat.warning")}</p>
            <p class="empty">{$assistantT("chat.empty")}</p>
        {/if}
        {#each assistantChat.messages as message (message.id)}
            <ChatMessage {message} />
        {/each}
    </div>
    {#if assistantChat.readOnly?.reason === "version"}
        <div class="notice">
            <p class="warning">{$assistantT("chat.readOnlyVersion")}</p>
            <Button type="button" variant="outline" size="sm" onclick={() => assistantChat.clear()}>
                {$assistantT("chat.newChat")}
            </Button>
        </div>
    {:else if assistantChat.readOnly?.reason === "archived"}
        <div class="notice">
            <p class="warning">{$assistantT("chat.readOnlyArchived")}</p>
            <Button type="button" variant="outline" size="sm" onclick={restore}>
                {$assistantT("history.restore")}
            </Button>
        </div>
    {:else if assistantChat.continued}
        <div class="notice">
            <p class="warning">{$assistantT("chat.continuedWarning")}</p>
        </div>
    {/if}
    <form
        class="input"
        onsubmit={(event) => {
            event.preventDefault();
            submit();
        }}
    >
        <textarea
            bind:value={input}
            onkeydown={onKeydown}
            rows="2"
            disabled={assistantChat.readOnly !== null}
            placeholder={$assistantT("chat.placeholder")}
            aria-label={$assistantT("chat.placeholder")}
        ></textarea>
        {#if assistantChat.busy}
            <Button type="button" variant="outline" onclick={() => assistantChat.stop()}>
                <SquareIcon size={16} />
                {$assistantT("chat.stop")}
            </Button>
        {:else}
            <Button type="submit" disabled={!canSend}>
                <SendIcon size={16} />
                {$assistantT("chat.send")}
            </Button>
        {/if}
    </form>
</div>

<style lang="scss">
    .chat {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-height: 0;
    }

    .list {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 0.75rem;
        min-height: 0;
        padding: 0.75rem;
        overflow-y: auto;
    }

    .warning {
        margin: 0;
        padding: 0.5rem 0.75rem;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: var(--accent);
        color: var(--accent-foreground);
        font-size: var(--font-size-xs);
    }

    .notice {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        margin: 0 0.75rem 0.5rem;

        p {
            flex: 1;
        }
    }

    .empty {
        margin: auto;
        font-size: var(--font-size-sm);
        color: var(--muted-foreground);
        text-align: center;
    }

    .input {
        display: flex;
        align-items: flex-end;
        gap: 0.5rem;
        padding: 0.75rem;
        border-top: 1px solid var(--border);

        textarea {
            flex: 1;
            min-width: 0;
            resize: none;
            padding: 0.5rem 0.75rem;
            border: 1px solid var(--border);
            border-radius: var(--radius);
            background: var(--background);
            color: var(--foreground);
            font: inherit;
            font-size: var(--font-size-sm);

            &:focus-visible {
                outline: none;
                border-color: var(--focus-ring);
            }
        }
    }

    @media (max-width: 767px) {
        .input {
            padding-bottom: calc(0.75rem + var(--font-size-xs) * 1.5);
        }
    }
</style>
