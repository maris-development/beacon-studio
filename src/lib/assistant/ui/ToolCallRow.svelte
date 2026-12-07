<script lang="ts">
    import CheckIcon from "@lucide/svelte/icons/check";
    import LoaderIcon from "@lucide/svelte/icons/loader-circle";
    import XIcon from "@lucide/svelte/icons/x";
    import { assistantT } from "../i18n";
    import type { ToolRow } from "../state/chat.svelte";
    import ApprovalCard from "./ApprovalCard.svelte";

    let { row }: { row: ToolRow } = $props();

    const label = $derived.by(() => {
        if (row.state === "running") {
            return $assistantT("chat.tool.running", { name: row.name });
        }
        if (row.state === "done") {
            return $assistantT("chat.tool.done", { name: row.name });
        }
        return $assistantT("chat.tool.failed", { name: row.name });
    });
</script>

<details class="tool" data-state={row.state}>
    <summary>
        <span class="mark" role="img" aria-label={label}>
            {#if row.state === "running"}
                <LoaderIcon class="spin" size={14} />
            {:else if row.state === "done"}
                <CheckIcon size={14} />
            {:else}
                <XIcon size={14} />
            {/if}
        </span>
        <span class="name">{row.name}</span>
    </summary>
    <div class="body">
        <p class="label">{$assistantT("chat.tool.arguments")}</p>
        <pre class="args">{row.args}</pre>
        {#if row.state === "failed" && row.error}
            <p class="error">{row.error}</p>
        {/if}
    </div>
</details>
{#if row.approval}
    <ApprovalCard rowId={row.id} approval={row.approval} />
{/if}

<style lang="scss">
    .tool {
        max-width: 90%;
        border: 1px solid var(--border);
        border-radius: var(--card-radius);
        font-size: var(--font-size-xs);
        color: var(--muted-foreground);

        &[data-state="failed"] .mark {
            color: var(--destructive);
        }
    }

    summary {
        display: flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.25rem 0.5rem;
        cursor: pointer;
    }

    .mark {
        display: inline-flex;

        :global(.spin) {
            animation: spin 1s linear infinite;
        }
    }

    .name,
    .args {
        font-family: var(--font-family-mono);
    }

    .body {
        padding: 0 0.5rem 0.5rem;
    }

    .label {
        margin: 0;
    }

    .args {
        margin: 0.125rem 0 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        color: var(--foreground);
    }

    .error {
        margin: 0.25rem 0 0;
        color: var(--destructive);
    }

    @keyframes spin {
        to {
            transform: rotate(360deg);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .mark :global(.spin) {
            animation: none;
        }
    }
</style>
