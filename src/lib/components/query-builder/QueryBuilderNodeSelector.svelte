<!--
	The first step of the query builder: the Beacon node.

	A query record owns its node, like it owns its table. Therefore this step
	comes before the table step. A switch of query block switches the node too.

	The component shows a value and reports a pick. It writes nothing. The parent
	calls `workspace.setActiveNode`, which empties the draft.

	`missingUrl` is the URL of a node that the query names, but that the node
	list does not hold. A share link gives this, and so does a node that the user
	removed. The component then offers to add that node.
-->
<script lang="ts">
    import CircleCheck from "@lucide/svelte/icons/circle-check";
    import ExternalLinkIcon from "@lucide/svelte/icons/external-link";
    import PlusIcon from "@lucide/svelte/icons/plus";
    import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
    import * as Select from "$lib/components/ui/select/index.js";
    import type { BeaconNode } from "@/beacon-api/types";
    import { nodes } from "@/services/beacon-node";
    import { ensureFresh } from "@/services/beacon-node-connect";
    import AddBeaconModal from "../modals/AddBeaconModal.svelte";
    import BeaconNodeStatus from "../BeaconNodeStatus.svelte";
    import Button from "../buttons/Button.svelte";
    import Card from "../card/Card.svelte";
    import ExternalLink from "../ExternalLink.svelte";
    import QueryBuilderStep from "./QueryBuilderStep.svelte";
    import QueryBuilderViewToggle, { type ViewMode } from "./QueryBuilderViewToggle.svelte";
    import { t } from "@/i18n";

    let {
        step,
        selected = null,
        missingUrl = null,
        nodesReady = true,
        done = false,
        onPick
    }: {
        /** The number of this step in the builder. */
        step: number;
        /** The node of the query now, or null while it has none. */
        selected?: BeaconNode | null;
        /** The URL of a node that the list does not hold, or null. */
        missingUrl?: string | null;
        /** False while the app still reads the public node list. */
        nodesReady?: boolean;
        /** True when the step is complete. See QueryBuilderStep. */
        done?: boolean;
        /** Called with the node the user picked. */
        onPick: (node: BeaconNode) => void;
    } = $props();

    let viewMode = $state<ViewMode>("cards");
    let viewModeInitialized = $state(false);
    let showAddModal = $state(false);

    // A short list fits in cards. A long list reads better as a dropdown. This
    // runs once, so a later pick of the user stays. See QueryBuilderTableSelector.
    $effect(() => {
        if (viewModeInitialized) return;

        viewMode = $nodes.length < 10 ? "cards" : "list";
        viewModeInitialized = true;
    });

    // Show a true status on every card. `ensureFresh` skips a check that is not
    // due, so this costs nothing on a second visit.
    $effect(() => {
        for (const node of $nodes) void ensureFresh(node);
    });

    // The dropdown binds a string, so it reports an id.
    let selectedId = $derived(selected?.id ?? "");

    function pickById(id: string): void {
        const node = $nodes.find((candidate) => candidate.id === id);
        if (node) onPick(node);
    }
</script>

{#if showAddModal}
    <AddBeaconModal
        presetUrl={missingUrl}
        onSave={() => (showAddModal = false)}
        onClose={() => (showAddModal = false)}
    />
{/if}

<QueryBuilderStep
    {step}
    {done}
    title={$t("query.node.title")}
    description={$t("query.node.description")}
>
    {#snippet actions()}
        <p class="node-count">{$t("query.node.count", { count: $nodes.length })}</p>
        <QueryBuilderViewToggle bind:mode={viewMode} />
    {/snippet}

    <div class="node-step">
        {#if !nodesReady && $nodes.length === 0}
            <p class="node-loading">{$t("query.node.loading")}</p>
        {/if}

        {#if missingUrl}
            <div class="missing-node">
                <TriangleAlertIcon size="1rem" />
                <p>
                    {$t("query.node.missingBeforeUrl")}
                    <strong>{missingUrl}</strong>{$t("query.node.missingAfterUrl")}
                </p>
                <Button onclick={() => (showAddModal = true)}>
                    {$t("query.node.add")}
                    <PlusIcon />
                </Button>
            </div>
        {/if}

        <div class="node-views">
            {#if viewMode === "cards"}
                <div class="cards-view">
                    {#each $nodes as node (node.id)}
                        <!-- The card is a button, so the link sits beside it, over the URL row. -->
                        <div class="node-card">
                            <Card
                                class={selected?.id === node.id ? "selected" : ""}
                                onclick={() => onPick(node)}
                            >
                                <div class="node-header">
                                    <h4>{node.name}</h4>
                                    {#if selected?.id === node.id}
                                        <CircleCheck class="check" size="1rem" />
                                    {:else}
                                        <BeaconNodeStatus health={node} variant="dot" />
                                    {/if}
                                </div>
                                <p class="node-url">{node.url}</p>
                            </Card>
                            <ExternalLink
                                href={node.url}
                                class="node-open"
                                title={$t("query.node.openUrl")}
                                aria-label={$t("query.node.openUrl")}
                            >
                                <ExternalLinkIcon size="0.875rem" />
                            </ExternalLink>
                        </div>
                    {/each}

                    <Card class="add-card" onclick={() => (showAddModal = true)}>
                        <div class="node-header">
                            <h4>{$t("query.node.add")}</h4>
                            <PlusIcon size="1rem" />
                        </div>
                        <p class="node-url">{$t("query.node.addDescription")}</p>
                    </Card>
                </div>
            {:else}
                <Select.Root
                    type="single"
                    name="beaconNode"
                    value={selectedId}
                    onValueChange={pickById}
                >
                    <Select.Trigger class="node-select-trigger">
                        {selected?.name ?? $t("query.node.placeholder")}
                    </Select.Trigger>
                    <Select.Content>
                        <Select.Group>
                            <Select.Label>{$t("query.node.listLabel")}</Select.Label>
                            {#each $nodes as node (node.id)}
                                <Select.Item value={node.id} label={node.name}>
                                    {node.name}
                                </Select.Item>
                            {/each}
                        </Select.Group>
                    </Select.Content>
                </Select.Root>
                {#if selected}
                    <ExternalLink
                        href={selected.url}
                        class="node-open"
                        title={$t("query.node.openUrl")}
                        aria-label={$t("query.node.openUrl")}
                    >
                        <ExternalLinkIcon size="0.875rem" />
                    </ExternalLink>
                {/if}
            {/if}
        </div>
    </div>
</QueryBuilderStep>

<style lang="scss">
    p.node-count {
        margin: 0;
    }

    .node-step {
        display: flex;
        flex-direction: column;
        gap: 1rem;
    }

    p.node-loading {
        margin: 0;
        font-size: var(--font-size-sm);
        color: var(--muted-foreground);
    }

    .missing-node {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 0.75rem;
        border: 1px solid var(--border);
        border-left: 3px solid var(--status-error);
        background-color: var(--muted);

        p {
            margin: 0;
            flex-grow: 1;
            font-size: var(--font-size-sm);
        }
    }

    .node-views {
        display: flex;
        align-items: center;
        gap: 0.5rem;

        :global(.node-open) {
            display: inline-flex;
            padding: 0.25rem;
            border-radius: var(--radius-sm);
            color: var(--muted-foreground);

            &:hover {
                color: var(--foreground);
                background-color: var(--accent);
            }
        }

        .cards-view {
            flex-grow: 1;
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(min(16rem, 100%), 1fr));
            gap: 0.5rem;

            :global(.card) {
                padding: 0.6rem;
            }

            :global(.card.selected) {
                border-color: var(--primary);
                background-color: var(--selected-background);

                :global(.check) {
                    color: var(--primary);
                    align-self: flex-start;
                }
            }

            :global(.card.add-card) {
                border-style: dashed;
            }

            div.node-card {
                position: relative;
                display: flex;
                flex-direction: column;

                :global(.card) {
                    flex-grow: 1;
                }

                // Centre the link on the URL row. The bottom offset equals the card padding.
                :global(.node-open) {
                    position: absolute;
                    right: 0.35rem;
                    bottom: 0.6rem;
                }

                p.node-url {
                    padding-right: 1.5rem;
                }
            }

            div.node-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 0.5rem;

                h4 {
                    margin: 0;
                }
            }

            p.node-url {
                margin: 0;
                font-size: var(--font-size-sm);
                color: var(--muted-foreground);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
        }

        :global(.node-select-trigger) {
            width: 180px;
        }
    }
</style>
