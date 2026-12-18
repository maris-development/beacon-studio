/** A value mark under the legend strip. `position` runs from 0 (left) to 1 (right). */
export interface LegendTick {
    position: number;
    value: number | string;
}

/** A date label is wide, so a date scale gets fewer ticks. */
const NUMBER_TICKS = 5;
const DATE_TICKS = 3;

/** Evenly spaced ticks from `min` at the left to `max` at the right. */
export function numericTicks(min: number, max: number, temporal: boolean): LegendTick[] {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
    if (min === max) return [{ position: 0.5, value: min }];

    let count = NUMBER_TICKS;
    if (temporal) count = DATE_TICKS;

    const ticks: LegendTick[] = [];
    for (let index = 0; index < count; index++) {
        const position = index / (count - 1);
        ticks.push({ position, value: min + position * (max - min) });
    }
    return ticks;
}

/**
 * The ticks with their text. A narrow range can format to the same text twice
 * ("1M", or one date), so a label equal to the one before it is dropped.
 */
export function labelTicks(
    ticks: LegendTick[],
    format: (value: number | string) => string
): { position: number; label: string }[] {
    const result: { position: number; label: string }[] = [];
    for (const tick of ticks) {
        const label = format(tick.value);
        if (result.length > 0 && result[result.length - 1].label === label) continue;
        result.push({ position: tick.position, label });
    }
    return result;
}

/** The first and the last value of a text column, sorted A to Z. */
export function categoryTicks(values: string[]): LegendTick[] {
    if (values.length === 0) return [];
    if (values.length === 1) return [{ position: 0.5, value: values[0] }];

    return [
        { position: 0, value: values[0] },
        { position: 1, value: values[values.length - 1] }
    ];
}
