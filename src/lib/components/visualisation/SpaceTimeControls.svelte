<!--
    @component
    Sets the time of the space scene: a date and a time of day, both in UTC.
    The Sun, the Moon, the stars and the night side follow it. "Now" goes back to the clock.
    Play runs the time forward at the chosen speed.
-->
<script lang="ts">
    import { onMount } from "svelte";
    import { t } from "@/i18n";
    import { Label } from "$lib/components/ui/label/index.js";
    import { Input } from "$lib/components/ui/input/index.js";
    import Button from "@/components/buttons/Button.svelte";
    import PlayIcon from "@lucide/svelte/icons/play";
    import PauseIcon from "@lucide/svelte/icons/pause";
    import {
        dateOfTime,
        minutesOfDay,
        SPACE_SPEEDS,
        withDate,
        withMinutesOfDay,
        type SpaceSpeedId
    } from "@/geo/space-scene";

    interface Props {
        /** Epoch milliseconds, or null for the current time. */
        time: number | null;
        /** True while the time runs forward. The owner runs the loop, so it outlives this component. */
        playing: boolean;
        onChange: (time: number | null) => void;
        onPlay: () => void;
        onPause: () => void;
        speed: SpaceSpeedId;
        onSpeed: (speed: SpaceSpeedId) => void;
    }

    let { time, playing, onChange, onPlay, onPause, speed, onSpeed }: Props = $props();

    const CLOCK_INTERVAL_MS = 30_000;

    let clock = $state(Date.now());
    const shown = $derived(time ?? clock);
    const minutes = $derived(minutesOfDay(shown));
    const label = $derived(
        `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`
    );

    onMount(() => {
        const timer = setInterval(() => (clock = Date.now()), CLOCK_INTERVAL_MS);
        return () => clearInterval(timer);
    });

    function setMinutes(event: Event): void {
        const value = Number((event.currentTarget as HTMLInputElement).value);
        onChange(withMinutesOfDay(shown, value));
    }

    function setDate(event: Event): void {
        const value = (event.currentTarget as HTMLInputElement).value;
        if (value) onChange(withDate(shown, value));
    }
</script>

<div class="space-time">
    <div class="label-row">
        <Label size="sm" for="spaceTime">{$t("map.space.time")}</Label>
        <span class="clock">{$t("map.space.timeOfDay", { time: label })}</span>
    </div>
    <div class="slider-row">
        {#if playing}
            <Button variant="ghost" size="icon" title={$t("map.space.pause")} onclick={onPause}>
                <PauseIcon />
            </Button>
        {:else}
            <Button variant="ghost" size="icon" title={$t("map.space.play")} onclick={onPlay}>
                <PlayIcon />
            </Button>
        {/if}
        <input
            id="spaceTime"
            type="range"
            min="0"
            max="1439"
            step="5"
            value={minutes}
            oninput={setMinutes}
        />
    </div>
    <div class="speed-row" role="group" aria-label={$t("map.space.speed")}>
        {#each SPACE_SPEEDS as option (option.id)}
            <Button
                variant={option.id === speed ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={option.id === speed}
                title={$t(`map.space.speedTitle.${option.id}`)}
                onclick={() => onSpeed(option.id)}>{$t(`map.space.speedLabel.${option.id}`)}</Button
            >
        {/each}
    </div>
    <div class="date-row">
        <Input
            type="date"
            value={dateOfTime(shown)}
            onchange={setDate}
            aria-label={$t("map.space.date")}
        />
        <Button
            variant="outline"
            size="sm"
            disabled={time === null}
            title={$t("map.space.nowTitle")}
            onclick={() => onChange(null)}>{$t("map.space.now")}</Button
        >
    </div>
</div>

<style lang="scss">
    .space-time {
        display: flex;
        flex-direction: column;
        gap: 0.1875rem;
        min-width: 0;

        .label-row {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 0.5rem;
        }

        .clock {
            color: var(--muted-foreground);
            font-size: var(--font-size-xs);
            font-variant-numeric: tabular-nums;
        }

        .slider-row {
            display: flex;
            gap: 0.25rem;
            align-items: center;

            input {
                flex: 1;
                min-width: 0;
            }
        }

        .speed-row {
            display: flex;
            gap: 0.125rem;
        }

        .date-row {
            display: flex;
            gap: 0.375rem;
            align-items: center;
        }
    }
</style>
