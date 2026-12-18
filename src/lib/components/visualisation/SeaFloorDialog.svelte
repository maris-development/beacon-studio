<script lang="ts">
    /**
     * SeaFloorDialog — the sea floor under the map points: the bathymetry source
     * and its opacity.
     *
     * Each control writes at once, and the backdrop stays clear, so the user sees
     * the effect on the map while the dialog is open.
     */
    import * as Select from "$lib/components/ui/select/index.js";
    import { Label } from "$lib/components/ui/label/index.js";
    import Button from "@/components/buttons/Button.svelte";
    import Modal from "@/components/modals/Modal.svelte";
    import {
        DEFAULT_SEA_FLOOR,
        DEFAULT_SEA_FLOOR_OPACITY,
        SEA_FLOOR_IDS,
        type SeaFloorChoice
    } from "@/geo/bathymetry";
    import type { MapViewController } from "./MapViewController.svelte";
    import { t } from "@/i18n";

    let { controller }: { controller: MapViewController } = $props();

    const CHOICES: SeaFloorChoice[] = ["off", ...SEA_FLOOR_IDS];

    function reset(): void {
        controller.seaFloor = DEFAULT_SEA_FLOOR;
        controller.seaFloorOpacity = DEFAULT_SEA_FLOOR_OPACITY;
    }
</script>

{#if controller.seaFloorOpen}
    <Modal
        title={$t("map.seaFloor.title")}
        width="340px"
        backdrop="clear"
        onClose={() => (controller.seaFloorOpen = false)}
    >
        <div class="sea-floor">
            <div class="field">
                <Label size="sm" for="seaFloorSource">{$t("map.seaFloor.source")}</Label>
                <Select.Root type="single" bind:value={controller.seaFloor}>
                    <Select.Trigger id="seaFloorSource" class="full-width"
                        >{$t(`map.seaFloor.choice.${controller.seaFloor}`)}</Select.Trigger
                    >
                    <Select.Content>
                        {#each CHOICES as choice (choice)}
                            <Select.Item value={choice} label={$t(`map.seaFloor.choice.${choice}`)}>
                                {$t(`map.seaFloor.choice.${choice}`)}
                            </Select.Item>
                        {/each}
                    </Select.Content>
                </Select.Root>
                <p class="hint">{$t(`map.seaFloor.hint.${controller.seaFloor}`)}</p>
            </div>

            {#if controller.seaFloor !== "off"}
                <div class="field">
                    <Label size="sm" for="seaFloorOpacity">{$t("map.seaFloor.opacity")}</Label>
                    <input
                        id="seaFloorOpacity"
                        type="range"
                        min="0.1"
                        max="1"
                        step="0.05"
                        bind:value={controller.seaFloorOpacity}
                    />
                </div>
            {/if}
        </div>

        <div slot="footer" class="footer">
            <Button variant="ghost" onclick={reset}>{$t("common.reset")}</Button>

            <span class="spacer"></span>

            <Button variant="default" onclick={() => (controller.seaFloorOpen = false)}
                >{$t("common.close")}</Button
            >
        </div>
    </Modal>
{/if}

<style lang="scss">
    .sea-floor {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;

        .field {
            display: flex;
            flex-direction: column;
            gap: 0.1875rem;
            min-width: 0;
        }

        :global(.full-width) {
            width: 100%;
        }

        .hint {
            margin: 0;
            color: var(--muted-foreground);
            font-size: var(--font-size-xs);
        }
    }

    .footer {
        display: flex;
        align-items: center;
        gap: 0.5rem;

        .spacer {
            flex-grow: 1;
        }
    }
</style>
