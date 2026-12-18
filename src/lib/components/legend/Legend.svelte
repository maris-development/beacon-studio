<!--
	The colour legend of the map viewer: the palette picker, and a strip with
	value ticks that shows the palette over its range.

	The component holds no scale. It reports a palette id, and the map builds its
	own colour table from it. The direction and the range are edited in the
	point style dialog; the cog beside the label opens it.

	The strip is built from the same `samplePalette` call as the colour bar of the
	chart explorer. Therefore a palette looks the same on both pages.
-->
<script lang="ts">
    import { Label } from "../ui/label";
    import Button from "@/components/buttons/Button.svelte";
    import PalettePicker from "@/components/palette/PalettePicker.svelte";
    import SettingsIcon from "@lucide/svelte/icons/settings";
    import { getColorTable, loadColormaps, paletteIndex, samplePalette } from "@/colors/palettes";
    import { COLOR_SCALE_BLIPS } from "./legend-defaults";
    import { categoryTicks, labelTicks, numericTicks } from "./legend-ticks";
    import { onMount } from "svelte";
    import { formatDate, formatNumber, t } from "@/i18n";

    let {
        colorScaleMin = null,
        colorScaleMax = null,
        autoColorScaleMin,
        autoColorScaleMax,
        palette = $bindable(""),
        paletteReverse = false,
        categories = null,
        categoryOverflow = null,
        temporal = false,
        onOpenStyle
    }: {
        /** Null shows the field empty ("auto") and paints with the matching auto bound. */
        colorScaleMin?: number | null;
        colorScaleMax?: number | null;
        /** The selected column's actual min/max, for the strip and for "auto". */
        autoColorScaleMin: number;
        autoColorScaleMax: number;
        palette?: string;
        paletteReverse?: boolean;
        /** The A to Z values of a non-numeric column. Empty when every value is null. Null for a numeric column. */
        categories?: string[] | null;
        /** The value limit that a text column passed. The map then paints one colour. */
        categoryOverflow?: number | null;
        /** True for a date or time column. The strip then shows its values as dates. */
        temporal?: boolean;
        /** Opens the point style dialog. */
        onOpenStyle: () => void;
    } = $props();

    const DAY_MS = 24 * 60 * 60 * 1000;

    /**
     * Flips once the colormap file has loaded. The strip below reads the palette
     * synchronously, so it must be built again after the load.
     */
    let palettesLoaded = $state(false);

    onMount(() => {
        loadColormaps().then(() => {
            palettesLoaded = true;
        });
    });

    /**
     * The blocks of the strip, with the value each one stands for.
     *
     * A reversed palette is drawn reversed, so the strip matches the map. The
     * values still run from the minimum to the maximum, left to right.
     */
    const strip = $derived.by(() => {
        void palettesLoaded;

        if (categories) return categoryStrip(categories);

        const min = colorScaleMin ?? autoColorScaleMin;
        const max = colorScaleMax ?? autoColorScaleMax;

        const colors = samplePalette(palette, COLOR_SCALE_BLIPS, paletteReverse);
        const span = max - min;
        const step = span / (COLOR_SCALE_BLIPS - 1);

        return colors.map((color, index) => ({
            color,
            value: stripLabel(min + index * step)
        }));
    });

    /** The value marks under the strip, with their text. */
    const ticks = $derived.by(() => {
        if (categories) return labelTicks(categoryTicks(categories), String);

        const min = colorScaleMin ?? autoColorScaleMin;
        const max = colorScaleMax ?? autoColorScaleMax;
        // A range inside one day needs the time, or all date labels are the same.
        const withTime = Math.abs(max - min) < DAY_MS;
        return labelTicks(numericTicks(min, max, temporal), (value) => tickLabel(value, withTime));
    });

    /** The text of a tick. A tick label is short, so a number is compact. */
    function tickLabel(value: number | string, withTime: boolean): string {
        if (typeof value === "string") return value;
        if (temporal && withTime) {
            return $formatDate(new Date(value), { dateStyle: "short", timeStyle: "short" });
        }
        if (temporal) return $formatDate(new Date(value), { dateStyle: "short" });
        return $formatNumber(value, { notation: "compact", maximumSignificantDigits: 3 });
    }

    /** The first label aligns left and the last aligns right, so neither leaves the strip. */
    function tickAlign(position: number): string {
        if (position === 0) return "start";
        if (position === 1) return "end";
        return "center";
    }

    /** The hover text of a block on the value scale. */
    function stripLabel(value: number): string {
        if (temporal)
            return $formatDate(new Date(value), { dateStyle: "short", timeStyle: "medium" });
        return String(Math.round(value * 100) / 100);
    }

    /**
     * One block per value, at most {@link COLOR_SCALE_BLIPS}. Each block takes the
     * colour that the map gives its value, and shows the value on hover.
     */
    function categoryStrip(values: string[]): { color: string; value: string }[] {
        const table = getColorTable(palette);
        const last = values.length - 1;
        const blocks = Math.min(values.length, COLOR_SCALE_BLIPS);
        const result: { color: string; value: string }[] = [];

        for (let block = 0; block < blocks; block++) {
            let rank = 0;
            if (blocks > 1) rank = Math.round((block * last) / (blocks - 1));

            result.push({
                color: table[paletteIndex(rank, 0, last, paletteReverse)],
                value: values[rank]
            });
        }

        return result;
    }
</script>

<div class="legend">
    <div class="field">
        <div class="label-row">
            <Label size="sm" for="legendPalette">{$t("palette.label")}</Label>

            <Button
                class="style-button"
                variant="ghost"
                size="icon"
                title={$t("map.pointStyle.open")}
                aria-label={$t("map.pointStyle.open")}
                onclick={onOpenStyle}
            >
                <SettingsIcon />
            </Button>
        </div>

        <PalettePicker
            id="legendPalette"
            value={palette}
            reverse={paletteReverse}
            onSelect={(id) => (palette = id)}
        />
    </div>

    {#if categoryOverflow !== null}
        <p class="categories">{$t("legend.tooManyValues", { count: categoryOverflow })}</p>
    {:else if categories?.length}
        <p class="categories">{$t("legend.categoryCount", { count: categories.length })}</p>
    {:else if categories}
        <p class="categories">{$t("legend.noValues")}</p>
    {/if}

    {#if categoryOverflow === null && strip.length > 0}
        <div class="colors" style="--blips: {strip.length};">
            <div class="colors-fill" aria-hidden="true">
                {#each strip as block, index (index)}
                    <span class="color-fill" style="background-color: {block.color};"></span>
                {/each}
            </div>

            <div class="colors-hover">
                {#each strip as block, index (index)}
                    <span class="color-hit" data-value={block.value}></span>
                {/each}
            </div>
        </div>

        {#if ticks.length > 0}
            <div class="ticks">
                {#each ticks as tick, index (index)}
                    <span
                        class="tick"
                        style="left: {tick.position * 100}%;"
                        data-align={tickAlign(tick.position)}
                    >
                        <span class="tick-mark"></span>
                        <span class="tick-label">{tick.label}</span>
                    </span>
                {/each}
            </div>
        {/if}
    {/if}
</div>

<style lang="scss">
    .legend {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;

        .field {
            display: flex;
            flex-direction: column;
            gap: 0.1875rem;
            min-width: 0;
        }

        .label-row {
            display: flex;
            align-items: center;
            justify-content: space-between;

            :global(.style-button) {
                width: 1.5rem;
                height: 1.5rem;
            }
        }

        .categories {
            margin: 0;
            font-size: var(--font-size-xs);
            color: var(--muted-foreground);
        }

        // The ticks sit close under the strip, not at the gap of the column.
        .ticks {
            position: relative;
            height: 1.25rem;
            margin-top: -0.5rem;
            font-size: var(--font-size-xs);
            color: var(--muted-foreground);

            .tick {
                position: absolute;
                top: 0;
                display: flex;
                flex-direction: column;
                align-items: center;
                transform: translateX(-50%);

                &[data-align="start"] {
                    align-items: flex-start;
                    transform: none;
                }

                &[data-align="end"] {
                    align-items: flex-end;
                    transform: translateX(-100%);
                }
            }

            .tick-mark {
                width: 1px;
                height: 0.25rem;
                background-color: var(--muted-foreground);
            }

            // A long text value must not run into the label at the other end.
            .tick-label {
                max-width: 7rem;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                line-height: 1;
            }
        }

        .colors {
            position: relative;
            overflow: visible;
            height: 0.75rem;

            .colors-fill {
                display: grid;
                grid-template-columns: repeat(var(--blips, 100), minmax(0, 1fr));
                gap: 0;
                overflow: hidden;
                border-radius: 0.375rem;
                height: 100%;
            }

            .color-fill {
                height: 100%;
            }

            .colors-hover {
                position: absolute;
                inset: 0;
                display: grid;
                grid-template-columns: repeat(var(--blips, 100), minmax(0, 1fr));
                gap: 0;
            }

            .color-hit {
                position: relative;
                height: 100%;

                &:hover {
                    &:after {
                        content: attr(data-value);
                        position: absolute;
                        bottom: 125%;
                        left: 50%;
                        transform: translateX(-50%);
                        background-color: var(--tooltip-background);
                        color: var(--tooltip-foreground);
                        padding: 0.3rem 0.5rem;
                        border-radius: 4px;
                        white-space: nowrap;
                        font-size: var(--font-size-xs);
                        pointer-events: none;
                        opacity: 1;
                        z-index: 3;
                    }

                    &::before {
                        content: "";
                        position: absolute;
                        bottom: calc(100% + 0.5em);
                        left: 50%;
                        transform: translateX(-50%);
                        border-width: 5px;
                        border-style: solid;
                        border-color: var(--tooltip-background) transparent transparent transparent;
                        z-index: 3;
                    }
                }
            }
        }
    }
</style>
