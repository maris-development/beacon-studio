<script lang="ts">
    /**
     * PointStyleDialog — the point settings of the map viewer: size, opacity,
     * palette direction and colour range.
     *
     * Each control writes at once, and the backdrop stays clear, so the user sees
     * the effect on the map while the dialog is open.
     */
    import { Input } from "$lib/components/ui/input/index.js";
    import { Label } from "$lib/components/ui/label/index.js";
    import Button from "@/components/buttons/Button.svelte";
    import Modal from "@/components/modals/Modal.svelte";
    import {
        DEFAULT_OPACITY,
        DEFAULT_POINT_SCALE,
        POINT_SCALE_MAX,
        POINT_SCALE_MIN,
        POINT_SCALE_STEP
    } from "./point-style";
    import { t } from "@/i18n";

    let {
        open = $bindable(false),
        pointScale = $bindable(DEFAULT_POINT_SCALE),
        opacity = $bindable(DEFAULT_OPACITY),
        paletteReverse = $bindable(false),
        colorScaleMin = $bindable(null),
        colorScaleMax = $bindable(null),
        showRange
    }: {
        open?: boolean;
        pointScale?: number;
        opacity?: number;
        paletteReverse?: boolean;
        /** Null shows the field empty ("auto"). */
        colorScaleMin?: number | null;
        colorScaleMax?: number | null;
        /** False for a text column, which has no value range. */
        showRange: boolean;
    } = $props();

    /** An empty field means "auto", which falls back to the column's actual range. */
    function numberOrNull(value: string): number | null {
        if (value.trim() === "") return null;

        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return null;
        return parsed;
    }

    function reset(): void {
        pointScale = DEFAULT_POINT_SCALE;
        opacity = DEFAULT_OPACITY;
        paletteReverse = false;
        colorScaleMin = null;
        colorScaleMax = null;
    }
</script>

{#if open}
    <Modal
        title={$t("map.pointStyle.title")}
        width="360px"
        backdrop="clear"
        onClose={() => (open = false)}
    >
        <div class="point-style">
            <div class="field">
                <div class="label-row">
                    <Label size="sm" for="pointScale">{$t("map.pointStyle.size")}</Label>
                    <span class="value"
                        >{$t("map.pointStyle.sizeValue", { scale: pointScale })}</span
                    >
                </div>
                <input
                    id="pointScale"
                    type="range"
                    min={POINT_SCALE_MIN}
                    max={POINT_SCALE_MAX}
                    step={POINT_SCALE_STEP}
                    bind:value={pointScale}
                />
            </div>

            <div class="field">
                <Label size="sm" for="pointOpacity">{$t("map.opacity")}</Label>
                <input
                    id="pointOpacity"
                    type="range"
                    min="0.1"
                    max="1"
                    step="0.05"
                    bind:value={opacity}
                />
            </div>

            <div class="reverse">
                <input id="pointPaletteReverse" type="checkbox" bind:checked={paletteReverse} />
                <Label for="pointPaletteReverse">{$t("palette.reverse")}</Label>
            </div>

            {#if showRange}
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
                            oninput={(event) =>
                                (colorScaleMin = numberOrNull(event.currentTarget.value))}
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
                            oninput={(event) =>
                                (colorScaleMax = numberOrNull(event.currentTarget.value))}
                            title={$t("legend.maximumTitle")}
                        />
                    </div>
                </div>
            {/if}
        </div>

        <div slot="footer" class="footer">
            <Button variant="ghost" onclick={reset}>{$t("common.reset")}</Button>

            <span class="spacer"></span>

            <Button variant="default" onclick={() => (open = false)}>{$t("common.close")}</Button>
        </div>
    </Modal>
{/if}

<style lang="scss">
    .point-style {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;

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

            .value {
                font-size: var(--font-size-xs);
                color: var(--muted-foreground);
            }
        }

        .reverse {
            display: flex;
            align-items: center;
            gap: 0.375rem;
            font-size: var(--font-size-sm);
        }

        // Two equal columns that may shrink. A long value must not widen the box.
        .range {
            display: grid;
            grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
            gap: 0.5rem;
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
