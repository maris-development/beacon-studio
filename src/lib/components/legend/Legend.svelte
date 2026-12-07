<!--
	The colour legend of the map viewer: the palette, the range it spans, and a
	strip that reads the two together.

	The component holds no scale. It reports a palette id, a direction and a
	range, and the map builds its own colour table from those. A function cannot
	be persisted, so a stored view can only carry those four values anyway.

	The strip is built from the same `samplePalette` call as the colour bar of the
	chart explorer. Therefore a palette looks the same on both pages.
-->
<script lang="ts">
    import { Input } from "../ui/input";
    import { Label } from "../ui/label";
    import PalettePicker from "@/components/palette/PalettePicker.svelte";
    import { getColorTable, loadColormaps, paletteIndex, samplePalette } from "@/colors/palettes";
    import { COLOR_SCALE_BLIPS } from "./legend-defaults";
    import { onMount } from "svelte";
    import { formatDate, t } from "@/i18n";

    let {
        colorScaleMin = $bindable(null),
        colorScaleMax = $bindable(null),
        autoColorScaleMin,
        autoColorScaleMax,
        palette = $bindable(""),
        paletteReverse = $bindable(false),
        categories = null,
        categoryOverflow = null,
        temporal = false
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
    } = $props();

    /** An empty field means "auto", which falls back to the column's actual range. */
    function numberOrNull(value: string): number | null {
        if (value.trim() === "") return null;

        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return null;
        return parsed;
    }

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
        <Label size="sm" for="legendPalette">{$t("palette.label")}</Label>
        <PalettePicker
            id="legendPalette"
            value={palette}
            reverse={paletteReverse}
            onSelect={(id) => (palette = id)}
        />
    </div>

    <div class="reverse">
        <input id="legendReverse" type="checkbox" bind:checked={paletteReverse} />
        <Label for="legendReverse">{$t("palette.reverse")}</Label>
    </div>

    {#if categoryOverflow !== null}
        <p class="categories">{$t("legend.tooManyValues", { count: categoryOverflow })}</p>
    {:else if categories?.length}
        <p class="categories">{$t("legend.categoryCount", { count: categories.length })}</p>
    {:else if categories}
        <p class="categories">{$t("legend.noValues")}</p>
    {:else}
        <div class="range">
            <div class="field">
                <Label size="sm" for="colorScaleMin">{$t("legend.minimum")}</Label>
                <Input
                    type="number"
                    step="any"
                    name="colorScaleMin"
                    id="colorScaleMin"
                    value={colorScaleMin ?? ""}
                    placeholder={$t("visualisation.auto")}
                    oninput={(event) => (colorScaleMin = numberOrNull(event.currentTarget.value))}
                    title={$t("legend.minimumTitle")}
                />
            </div>

            <div class="field">
                <Label size="sm" for="colorScaleMax">{$t("legend.maximum")}</Label>
                <Input
                    type="number"
                    step="any"
                    name="colorScaleMax"
                    id="colorScaleMax"
                    value={colorScaleMax ?? ""}
                    placeholder={$t("visualisation.auto")}
                    oninput={(event) => (colorScaleMax = numberOrNull(event.currentTarget.value))}
                    title={$t("legend.maximumTitle")}
                />
            </div>
        </div>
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

        .reverse {
            display: flex;
            align-items: center;
            gap: 0.375rem;
            font-size: var(--font-size-sm);
        }

        .categories {
            margin: 0;
            font-size: var(--font-size-xs);
            color: var(--muted-foreground);
        }

        // Two equal columns that may shrink. A long value must not widen the box.
        .range {
            display: grid;
            grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
            gap: 0.5rem;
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
