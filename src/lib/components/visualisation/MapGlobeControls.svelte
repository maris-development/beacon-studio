<script lang="ts">
    import PlayIcon from "@lucide/svelte/icons/play";
    import PauseIcon from "@lucide/svelte/icons/pause";
    import GlobeIcon from "@lucide/svelte/icons/globe";
    import MapIcon from "@lucide/svelte/icons/map";
    import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
    import SparklesIcon from "@lucide/svelte/icons/sparkles";
    import LayersIcon from "@lucide/svelte/icons/layers";
    import { t } from "@/i18n";
    import type { MapViewController } from "./MapViewController.svelte";

    /** The buttons of the globe control. `GlobeControlHost` mounts them into the MapLibre control group. */
    let { controller }: { controller: MapViewController } = $props();

    const globeTitle = $derived.by(() => {
        if (controller.globe) return $t("map.control.globeDisable");
        return $t("map.control.globeEnable");
    });
    const rotateTitle = $derived.by(() => {
        if (controller.rotate) return $t("map.control.rotatePause");
        return $t("map.control.rotatePlay");
    });
</script>

<!-- The icon shows the view that a click switches to. -->
<button
    type="button"
    class="icon-button"
    title={globeTitle}
    aria-label={globeTitle}
    aria-pressed={controller.globe}
    onclick={() => controller.setGlobe(!controller.globe)}
>
    {#if controller.globe}
        <MapIcon aria-hidden="true" />
    {:else}
        <GlobeIcon aria-hidden="true" />
    {/if}
</button>

{#if controller.globe}
    <button
        type="button"
        class="icon-button"
        title={rotateTitle}
        aria-label={rotateTitle}
        aria-pressed={controller.rotate}
        onclick={() => controller.setRotate(!controller.rotate)}
    >
        {#if controller.rotate}
            <PauseIcon aria-hidden="true" />
        {:else}
            <PlayIcon aria-hidden="true" />
        {/if}
    </button>

    <button
        type="button"
        class="icon-button"
        title={$t("map.control.resetView")}
        aria-label={$t("map.control.resetView")}
        onclick={() => controller.resetView()}
    >
        <RotateCcwIcon aria-hidden="true" />
    </button>

    <button
        type="button"
        class="icon-button"
        title={$t("map.space.open")}
        aria-label={$t("map.space.open")}
        aria-pressed={controller.spaceOpen}
        onclick={() => (controller.spaceOpen = !controller.spaceOpen)}
    >
        <SparklesIcon aria-hidden="true" />
    </button>
{/if}

<!-- The sea floor applies to the flat map and to the globe. -->
<button
    type="button"
    class="icon-button"
    title={$t("map.seaFloor.open")}
    aria-label={$t("map.seaFloor.open")}
    aria-pressed={controller.seaFloorOpen}
    onclick={() => (controller.seaFloorOpen = !controller.seaFloorOpen)}
>
    <LayersIcon aria-hidden="true" />
</button>

<style lang="scss">
    .icon-button {
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--foreground);

        :global(svg) {
            width: 1rem;
            height: 1rem;
        }
    }
</style>
