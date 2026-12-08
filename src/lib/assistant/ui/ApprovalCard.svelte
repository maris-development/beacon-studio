<script lang="ts">
    import Button from "@/components/buttons/Button.svelte";
    import { assistantT, type AssistantMessageKey } from "../i18n";
    import { approvalDisclosures } from "./approval-items";
    import { assistantChat, type ToolRow } from "../state/chat.svelte";
    import { assistantConfig } from "../state/config";
    import { assistantWindow } from "../state/window";

    let { rowId, approval }: { rowId: string; approval: NonNullable<ToolRow["approval"]> } =
        $props();

    const host = $derived.by(() => {
        const baseUrl = $assistantConfig.baseUrl.trim();
        try {
            return new URL(baseUrl).host;
        } catch {
            return baseUrl;
        }
    });

    const items = $derived(
        approvalDisclosures(approval.request.kind, $assistantConfig.permissions)
            .map((key) => $assistantT(key))
            .join(", ")
    );

    const titleKey = $derived.by((): AssistantMessageKey => {
        const { kind, view } = approval.request;
        if (kind === "preview") {
            return "approval.title.preview";
        }
        if (kind === "view") {
            if (view === "map") {
                return "approval.title.viewMap";
            }
            if (view === "table") {
                return "approval.title.viewTable";
            }
            return "approval.title.viewChart";
        }
        return "approval.title.columnValues";
    });

    const title = $derived($assistantT(titleKey));

    function openSettings() {
        assistantWindow.update((state) => ({ ...state, view: "settings" }));
    }
</script>

<div class="approval" role="group" aria-label={title} data-state={approval.state}>
    <p class="title">{title}</p>
    <span class="sr-only" aria-live="polite">
        {#if approval.state === "waiting"}{title}{/if}
    </span>
    <p class="node">{$assistantT("approval.node", { node: approval.request.node })}</p>
    {#each approval.request.statements as statement, index (index)}
        <pre class="statement">{statement}</pre>
    {/each}
    {#if approval.request.json !== null}
        <details class="json">
            <summary>{$assistantT("approval.json")}</summary>
            <pre class="statement">{approval.request.json}</pre>
        </details>
    {/if}
    {#if approval.request.kind === "view"}
        <p class="node">{$assistantT("approval.viewRun")}</p>
    {/if}
    <p class="sends">{$assistantT("approval.sends", { host, items })}</p>
    <button type="button" class="settings-link" onclick={openSettings}>
        {$assistantT("approval.settings")}
    </button>
    {#if approval.state === "waiting"}
        <div class="buttons">
            <Button
                variant="confirm"
                size="sm"
                onclick={() => assistantChat.answerApproval(rowId, true)}
            >
                {$assistantT("approval.approve")}
            </Button>
            <Button
                variant="deny"
                size="sm"
                onclick={() => assistantChat.answerApproval(rowId, false)}
            >
                {$assistantT("approval.deny")}
            </Button>
        </div>
    {:else if approval.state === "approved"}
        <p class="result">{$assistantT("approval.approved")}</p>
    {:else}
        <p class="result">{$assistantT("approval.denied")}</p>
    {/if}
</div>

<style lang="scss">
    .approval {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        max-width: 90%;
        padding: 0.5rem;
        border: 1px solid var(--border);
        border-radius: var(--card-radius);
        font-size: var(--font-size-xs);
        color: var(--foreground);

        &[data-state="waiting"] {
            border-color: var(--primary);
        }

        p {
            margin: 0;
        }
    }

    .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }

    .title {
        font-weight: 600;
    }

    .node,
    .sends,
    .result {
        color: var(--muted-foreground);
    }

    .statement {
        max-height: 8rem;
        margin: 0;
        padding: 0.25rem 0.375rem;
        border-radius: var(--card-radius);
        background: var(--muted);
        font-family: var(--font-family-mono);
        white-space: pre-wrap;
        overflow: auto;
        overflow-wrap: anywhere;
    }

    .json summary {
        cursor: pointer;
    }

    .settings-link {
        align-self: flex-start;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        color: var(--primary);
        text-decoration: underline;
        cursor: pointer;
    }

    .buttons {
        display: flex;
        gap: 0.375rem;
    }
</style>
