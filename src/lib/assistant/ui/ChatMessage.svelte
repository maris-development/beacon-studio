<script lang="ts">
    import { assistantT } from "../i18n";
    import type { DisplayMessage } from "../state/chat.svelte";
    import ToolCallRow from "./ToolCallRow.svelte";

    let { message }: { message: DisplayMessage } = $props();
</script>

<div class="message" class:user={message.role === "user"} data-state={message.state}>
    {#each message.tools as row (row.id)}
        <ToolCallRow {row} />
    {/each}
    {#if message.text !== "" || message.state === "streaming" || (message.state !== "failed" && message.tools.length === 0)}
        <div class="bubble">
            <span class="text">{message.text}</span>
            {#if message.state === "streaming" && message.text === ""}
                <span class="typing" aria-hidden="true">...</span>
            {/if}
        </div>
    {/if}
    {#if message.notice}
        <p class="note" role="status">{$assistantT(`chat.notice.${message.notice}`)}</p>
    {/if}
    {#if message.state === "stopped"}
        <p class="note">{$assistantT("chat.stopped")}</p>
    {/if}
    {#if message.state === "failed" && message.error}
        <p class="note error" role="alert">
            {#if "key" in message.error}
                {$assistantT(message.error.key)}
            {:else}
                {message.error.text}
            {/if}
        </p>
    {/if}
</div>

<style lang="scss">
    .message {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 0.25rem;

        &.user {
            align-items: flex-end;

            .bubble {
                background: var(--primary);
                color: var(--primary-foreground);
            }
        }
    }

    .bubble {
        max-width: 90%;
        padding: 0.5rem 0.75rem;
        border-radius: var(--card-radius);
        background: var(--muted);
        color: var(--foreground);
        font-size: var(--font-size-sm);
        line-height: 1.4;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }

    .note {
        margin: 0;
        font-size: var(--font-size-xs);
        color: var(--muted-foreground);

        &.error {
            color: var(--destructive);
        }
    }
</style>
