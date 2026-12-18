<script lang="ts">
    /**
     * SpaceDialog — the space options of the globe: the stars, the Sun and the
     * Moon, the night side, and the time of the scene.
     *
     * Each control writes at once, and the backdrop stays clear, so the user sees
     * the effect on the globe while the dialog is open.
     */
    import { Checkbox } from "$lib/components/ui/checkbox/index.js";
    import { Label } from "$lib/components/ui/label/index.js";
    import Button from "@/components/buttons/Button.svelte";
    import Modal from "@/components/modals/Modal.svelte";
    import SpaceTimeControls from "./SpaceTimeControls.svelte";
    import { DEFAULT_SPACE_SPEED } from "@/geo/space-scene";
    import type { MapViewController } from "./MapViewController.svelte";
    import { t } from "@/i18n";

    let { controller }: { controller: MapViewController } = $props();

    function reset(): void {
        controller.spaceStars = true;
        controller.spaceBodies = true;
        controller.daylight = true;
        controller.spaceSpeed = DEFAULT_SPACE_SPEED;
        controller.setSpaceTime(null);
    }
</script>

{#if controller.spaceOpen && controller.globe}
    <Modal
        title={$t("map.space.title")}
        width="320px"
        backdrop="clear"
        onClose={() => (controller.spaceOpen = false)}
    >
        <div class="space-options">
            <div class="option">
                <Checkbox id="spaceStars" bind:checked={controller.spaceStars} />
                <Label for="spaceStars">{$t("map.space.stars")}</Label>
            </div>
            <div class="option">
                <Checkbox id="spaceBodies" bind:checked={controller.spaceBodies} />
                <Label for="spaceBodies">{$t("map.space.bodies")}</Label>
            </div>
            <div class="option">
                <Checkbox id="daylight" bind:checked={controller.daylight} />
                <Label for="daylight">{$t("map.space.daylight")}</Label>
            </div>

            <!-- The time moves only the Sun, the Moon and the night side. -->
            {#if controller.spaceBodies || controller.daylight}
                <SpaceTimeControls
                    time={controller.spaceTime}
                    playing={controller.spacePlaying}
                    onChange={(time) => controller.setSpaceTime(time)}
                    onPlay={() => controller.playSpaceTime()}
                    onPause={() => controller.pauseSpaceTime()}
                    speed={controller.spaceSpeed}
                    onSpeed={(speed) => (controller.spaceSpeed = speed)}
                />
            {/if}
        </div>

        <div slot="footer" class="footer">
            <Button variant="ghost" onclick={reset}>{$t("common.reset")}</Button>

            <span class="spacer"></span>

            <Button variant="default" onclick={() => (controller.spaceOpen = false)}
                >{$t("common.close")}</Button
            >
        </div>
    </Modal>
{/if}

<style lang="scss">
    .space-options {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;

        .option {
            display: flex;
            align-items: center;
            gap: 0.375rem;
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
