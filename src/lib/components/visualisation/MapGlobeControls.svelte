<script lang="ts">
    import PlayIcon from "@lucide/svelte/icons/play";
    import PauseIcon from "@lucide/svelte/icons/pause";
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

<button
    type="button"
    class={controller.globe ? "maplibregl-ctrl-globe-enabled" : "maplibregl-ctrl-globe"}
    title={globeTitle}
    aria-label={globeTitle}
    aria-pressed={controller.globe}
    onclick={() => controller.setGlobe(!controller.globe)}
>
    <span class="maplibregl-ctrl-icon" aria-hidden="true"></span>
</button>

{#if controller.globe}
    <button
        type="button"
        class="rotate"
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
{/if}

<style lang="scss">
    .rotate {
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
