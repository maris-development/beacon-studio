<script lang="ts">
    import { assistantT } from "../i18n";
    import type { DisplayMessage } from "../state/chat.svelte";
    import { renderMarkdown } from "./markdown";
    import ToolCallRow from "./ToolCallRow.svelte";

    let { message }: { message: DisplayMessage } = $props();

    const html = $derived.by(() => {
        if (message.role === "assistant") {
            return renderMarkdown(message.text);
        }
        return "";
    });
</script>

<div class="message" class:user={message.role === "user"} data-state={message.state}>
    {#each message.tools as row (row.id)}
        <ToolCallRow {row} />
    {/each}
    {#if message.text !== "" || message.state === "streaming" || (message.state !== "failed" && message.tools.length === 0)}
        <div class="bubble">
            {#if message.role === "assistant"}
                <!-- renderMarkdown sanitizes the HTML. -->
                <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                <div class="markdown">{@html html}</div>
            {:else}
                <span class="text">{message.text}</span>
            {/if}
            {#if message.state === "streaming" && message.text === ""}
                <span class="typing" aria-hidden="true">...</span>
            {/if}
        </div>
    {/if}
    {#if message.notice}
        <p class="note" role="status">
            {$assistantT(`chat.notice.${message.notice}`, message.noticeValues ?? undefined)}
        </p>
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
        overflow-wrap: anywhere;

        .text {
            white-space: pre-wrap;
        }
    }

    .markdown {
        > :global(:first-child) {
            margin-top: 0;
        }

        > :global(:last-child) {
            margin-bottom: 0;
        }

        :global(p),
        :global(ul),
        :global(ol),
        :global(pre),
        :global(blockquote),
        :global(table) {
            margin: 0.5rem 0;
        }

        :global(ul),
        :global(ol) {
            padding-left: 1.25rem;
        }

        :global(ul) {
            list-style: disc;
        }

        :global(ol) {
            list-style: decimal;
        }

        :global(code) {
            font-family: var(--font-family-mono);
            font-size: var(--font-size-xs);
        }

        :global(pre) {
            padding: 0.5rem;
            overflow-x: auto;
            border-radius: var(--card-radius);
            background: var(--background);
        }

        :global(blockquote) {
            padding-left: 0.5rem;
            border-left: 2px solid var(--border);
            color: var(--muted-foreground);
        }

        :global(a) {
            color: var(--primary);
            text-decoration: underline;
        }

        :global(table) {
            display: block;
            overflow-x: auto;
            border-collapse: collapse;
            font-size: var(--font-size-xs);
        }

        :global(th),
        :global(td) {
            padding: 0.125rem 0.375rem;
            border: 1px solid var(--border);
            text-align: left;
            overflow-wrap: normal;
        }

        :global(hr) {
            margin: 0.5rem 0;
            border: 0;
            border-top: 1px solid var(--border);
        }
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
