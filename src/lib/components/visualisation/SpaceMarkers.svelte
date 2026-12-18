<!--
    Markers for the Sun and the Moon. A body in view gets a label under it. A
    body off the screen or behind the Earth gets a marker on the screen edge
    that points toward it. A click turns the globe so the body shows.
-->
<script lang="ts">
    import { onMount, tick } from "svelte";
    import SunIcon from "@lucide/svelte/icons/sun";
    import MoonIcon from "@lucide/svelte/icons/moon";
    import ArrowUpIcon from "@lucide/svelte/icons/arrow-up";
    import { t } from "@/i18n";
    import {
        BODY_DISPLAY_SCALE,
        cameraBasis,
        centreToSee,
        edgePoint,
        EARTH_RADIUS_KM,
        MOON_RADIUS,
        moonPosition,
        screenPlace,
        SUN_ANGULAR_RADIUS,
        sunDirection,
        TAN_HALF_FOV,
        type SpaceTarget,
        type SpaceView
    } from "@/geo/space-scene";

    interface Props {
        view: () => SpaceView | null;
        /** Fly the camera to a map centre. */
        lookAt: (centre: { lng: number; lat: number }) => void;
    }

    let { view, lookAt }: Props = $props();

    type BodyId = "sun" | "moon";

    /** What the markup shows. It changes only when a body comes into view, leaves it, or goes behind the Earth. */
    interface MarkerState {
        id: BodyId;
        /** True for a label under a body in view, false for a marker on the edge. */
        inView: boolean;
        hidden: boolean;
    }

    let container: HTMLDivElement;
    let markers = $state<MarkerState[]>([]);
    let moonKilometres = $state(0);
    // The loop moves these elements on every frame, with no re-render.
    const buttons: Partial<Record<BodyId, HTMLButtonElement>> = {};
    const arrows: Partial<Record<BodyId, HTMLSpanElement>> = {};
    let targets: Record<BodyId, SpaceTarget> | null = null;

    /** The Sun and the Moon move slowly: one new place per second is enough. */
    const EPHEMERIS_INTERVAL_MS = 1000;
    /** The distance of an edge marker from the edge, CSS pixels. */
    const EDGE_MARGIN = 12;
    /** The gap between a body and its label, CSS pixels. */
    const LABEL_GAP = 8;
    const BODIES: BodyId[] = ["sun", "moon"];

    /** Place one marker. Returns its state for the markup. */
    function place(
        id: BodyId,
        target: SpaceTarget,
        camera: SpaceView,
        width: number,
        height: number
    ): MarkerState {
        const spot = screenPlace(cameraBasis(camera), target, width, height);
        const button = buttons[id];
        const inView = spot.inView && !spot.hidden;

        if (inView) {
            const pixelsPerRadian = height / 2 / TAN_HALF_FOV;
            let radius = SUN_ANGULAR_RADIUS * BODY_DISPLAY_SCALE * pixelsPerRadian;
            if (id === "moon")
                radius = ((MOON_RADIUS * BODY_DISPLAY_SCALE) / spot.distance) * pixelsPerRadian;
            if (button) {
                button.style.transform = `translate(${spot.x}px, ${spot.y + radius + LABEL_GAP}px) translate(-50%, 0)`;
            }
        } else if (button) {
            // Anchor on the edge, and move the marker inward by its own size, so no text leaves the screen.
            const edge = edgePoint(spot.heading, width, height, EDGE_MARGIN);
            const shiftX = -50 - 50 * Math.sin(spot.heading);
            const shiftY = -50 + 50 * Math.cos(spot.heading);
            button.style.transform = `translate(${edge.x}px, ${edge.y}px) translate(${shiftX}%, ${shiftY}%)`;
        }
        const arrow = arrows[id];
        if (arrow) arrow.style.transform = `rotate(${(spot.heading * 180) / Math.PI}deg)`;

        return { id, inView, hidden: spot.hidden };
    }

    function nameOf(id: BodyId): string {
        return $t(`map.space.${id}`);
    }

    function titleOf(id: BodyId): string {
        if (id === "moon")
            return $t("map.space.moonTitle", { name: nameOf(id), kilometres: moonKilometres });
        return $t("map.space.lookAt", { name: nameOf(id) });
    }

    function look(id: BodyId): void {
        const camera = view();
        if (!camera || !targets) return;
        lookAt(centreToSee(targets[id], camera, camera.distance));
    }

    function sameStates(a: MarkerState[], b: MarkerState[]): boolean {
        if (a.length !== b.length) return false;
        return a.every(
            (state, index) => state.inView === b[index].inView && state.hidden === b[index].hidden
        );
    }

    onMount(() => {
        let frame = 0;
        let ephemerisAt = -Infinity;
        let ephemerisTime: number | null = null;

        const update = (now: number) => {
            frame = requestAnimationFrame(update);

            const camera = view();
            const sceneTime = camera?.time ?? null;
            const clockDue = sceneTime === null && now - ephemerisAt > EPHEMERIS_INTERVAL_MS;
            if (!targets || sceneTime !== ephemerisTime || clockDue) {
                ephemerisAt = now;
                ephemerisTime = sceneTime;
                const time = new Date(sceneTime ?? Date.now());
                const moon = moonPosition(time);
                targets = { sun: { direction: sunDirection(time) }, moon: { point: moon } };
                moonKilometres = Math.round(Math.hypot(...moon) * EARTH_RADIUS_KM);
            }

            const width = container.clientWidth;
            const height = container.clientHeight;
            if (!camera || width === 0 || height === 0) {
                if (markers.length) markers = [];
                return;
            }

            const next = BODIES.map((id) => place(id, targets![id], camera, width, height));
            if (!sameStates(markers, next)) {
                markers = next;
                // A new element has no place yet: place it before it paints.
                void tick().then(() => {
                    for (const id of BODIES) place(id, targets![id], camera, width, height);
                });
            }
        };

        frame = requestAnimationFrame(update);
        return () => cancelAnimationFrame(frame);
    });
</script>

<div bind:this={container} class="space-markers">
    {#each markers as marker (marker.id)}
        <button
            bind:this={buttons[marker.id]}
            type="button"
            class="marker"
            class:in-view={marker.inView}
            title={titleOf(marker.id)}
            onclick={() => look(marker.id)}
        >
            {#if marker.id === "sun"}
                <SunIcon />
            {:else}
                <MoonIcon />
            {/if}
            <span>
                {#if marker.hidden}
                    {$t("map.space.behindEarth", { name: nameOf(marker.id) })}
                {:else}
                    {nameOf(marker.id)}
                {/if}
            </span>
            {#if !marker.inView}
                <span bind:this={arrows[marker.id]} class="arrow"><ArrowUpIcon /></span>
            {/if}
        </button>
    {/each}
</div>

<style lang="scss">
    .space-markers {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        pointer-events: none;
    }

    .marker {
        position: absolute;
        left: 0;
        top: 0;
        // The loop sets the transform on every frame.
        will-change: transform;
        display: flex;
        align-items: center;
        gap: 0.3rem;
        padding: 0.2rem 0.55rem;
        border: 1px solid var(--border);
        border-radius: 999px;
        background: color-mix(in srgb, var(--card) 80%, transparent);
        color: var(--foreground);
        font-size: var(--font-size-xs);
        white-space: nowrap;
        cursor: pointer;
        pointer-events: auto;
        opacity: 0.85;

        &:hover {
            opacity: 1;
        }

        &.in-view {
            opacity: 0.7;
        }

        :global(svg) {
            width: 0.85rem;
            height: 0.85rem;
        }

        .arrow {
            display: flex;
        }
    }
</style>
