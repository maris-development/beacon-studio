# Point Style Dialog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the point settings of the map viewer into a "Point style" dialog, add a point size, and put value ticks under the legend strip.

**Architecture:** Two pure modules hold the arithmetic: `point-style.ts` (size factor, radius) and `legend-ticks.ts` (tick positions and values). `MapViewController` stores `pointScale` per block in `view.map`. `Legend.svelte` keeps the picker and the strip, and gets a cog and the ticks. A new `PointStyleDialog.svelte` on `Modal` (clear backdrop) edits the controller state live.

**Tech Stack:** Svelte 5, TypeScript, SCSS, deck.gl `GeoArrowScatterplotLayer`, Vitest, svelte-i18n.

**Spec:** `docs/superpowers/specs/2026-12-18-point-style-dialog-design.md`

## Global Constraints

- Point size: factor 0.25 to 4, step 0.25, default 1.
- Opacity: 0.1 to 1, step 0.05, default 1 (current values).
- All values are per block in `view.map` (`MapViewState`). No global setting. No migration: a missing or bad value reads as the default.
- `Modal` prop `backdrop: "dim" | "clear"`, default `"dim"`. Other callers do not change.
- Ticks: numbers 5 (0, 25, 50, 75, 100 %), dates 3 (0, 50, 100 %), text columns 2 (first and last value).
- Every visible string comes from `src/lib/i18n/locales/en.json`. Reuse `map.opacity`, `palette.reverse`, `legend.minimum`, `legend.maximum`, `legend.minimumTitle`, `legend.maximumTitle`, `common.reset`, `common.close`, `visualisation.auto`.
- New keys: `map.pointStyle.open` = "Change the point style", `map.pointStyle.title` = "Point style", `map.pointStyle.size` = "Point size", `map.pointStyle.sizeValue` = "{scale, number}×".
- SCSS only. Colours only through tokens. Font sizes only through `--font-size-*`.
- Prefer `if`/`else` over `?:` in script code.
- Tests go in a `tests/` folder next to the code.
- Commits: propose files and message, and wait for the user's "yes". Put Prettier formatting of a touched file in its own commit before the real change (AGENTS.md).
- Do not start `npm run dev`. Ask the user for a running dev server for the smoke test.

## Review Focus

1. Min equal to max (a column with one value, or the user types the same number): the strip still shows, and the ticks show one label, not five copies.
2. Min greater than max (user input): ticks keep their place left to right; the labels run from min to max as typed.
3. A stored `pointScale` of 0, negative, `NaN` or a string (hand-edited record): the map draws at 1×.
4. A grid dataset (ERA5) at 4×: cells grow with the factor and have no pixel cap, so they overlap. That is expected; at 1× the cells must still join exactly.
5. A text column with one value, or with no values: one tick or no tick, and no crash.

Tests for 1, 2, 3 and 5 are in Tasks 1 and 3. Item 4 is part of the smoke test in Task 6.

---

### Task 1: Point style arithmetic

**Files:**
- Create: `src/lib/components/visualisation/point-style.ts`
- Test: `src/lib/components/visualisation/tests/point-style.test.ts`

**Interfaces:**
- Produces:
  - `POINT_SCALE_MIN = 0.25`, `POINT_SCALE_MAX = 4`, `POINT_SCALE_STEP = 0.25`, `DEFAULT_POINT_SCALE = 1`, `DEFAULT_OPACITY = 1`
  - `normalisePointScale(value: unknown): number`
  - `interface PointRadius { radius: number; radiusMinPixels: number; radiusMaxPixels: number }`
  - `pointRadius(gridRadius: number | null, scale: number): PointRadius`

- [ ] **Step 1: Write the failing tests**

```ts
describe("normalisePointScale", () => {
    it("keeps a value in range", () => expect(normalisePointScale(2.5)).toBe(2.5));
    it("clamps to the range", () => {
        expect(normalisePointScale(10)).toBe(4);
        expect(normalisePointScale(0.1)).toBe(0.25);
    });
    it.each([undefined, null, 0, -1, NaN, Infinity, "2"])("reads %s as 1", (value) =>
        expect(normalisePointScale(value)).toBe(1)
    );
});

describe("pointRadius", () => {
    it("gives the scattered defaults at 1x", () =>
        expect(pointRadius(null, 1)).toEqual({ radius: 100, radiusMinPixels: 3, radiusMaxPixels: 20 }));
    it("scales the pixel limits of scattered points", () =>
        expect(pointRadius(null, 2)).toEqual({ radius: 200, radiusMinPixels: 6, radiusMaxPixels: 40 }));
    it("scales only the radius of grid cells", () =>
        expect(pointRadius(5000, 2)).toEqual({ radius: 10000, radiusMinPixels: 1, radiusMaxPixels: Number.MAX_SAFE_INTEGER }));
});
```

- [ ] **Step 2: Run** `npx vitest run src/lib/components/visualisation/tests/point-style.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement the module.** `normalisePointScale`: a finite number above 0 is clamped to the range; all else gives 1. `pointRadius` moves the rule of `MapViewController.createLayer` (lines 985-992) here and multiplies by `scale`.

- [ ] **Step 4: Run the same command.** Expected: PASS.

- [ ] **Step 5: Propose a commit:** "Add the point size arithmetic of the map".

### Task 2: Point size in the controller and the stored view

**Files:**
- Modify: `src/lib/stores/stored-query.ts:61-81` (`MapViewState`)
- Modify: `src/lib/components/visualisation/MapViewController.svelte.ts` (state near line 141, `applyViewState` near 429, `viewStateFor` near 460, `createLayer` 979-1027)
- Modify: `src/routes/visualisations/map-viewer/+page.svelte:110-113` (repaint effect)

**Interfaces:**
- Consumes: `normalisePointScale`, `pointRadius`, `DEFAULT_POINT_SCALE` (Task 1).
- Produces: `MapViewController.pointScale: number` (a `$state`, default 1). `MapViewState.pointScale?: number`, with doc comment "The size factor of the points. Missing in an old record, which reads as 1."

- [ ] **Step 1: Add `pointScale?: number` to `MapViewState`.**
- [ ] **Step 2: Add `pointScale = $state(DEFAULT_POINT_SCALE)` to the controller.** `applyViewState` sets `this.pointScale = normalisePointScale(view?.pointScale)`. `viewStateFor` adds `pointScale: this.pointScale`.
- [ ] **Step 3: In `createLayer`, replace lines 985-992 with `pointRadius(this.gridRadius, this.pointScale)`.** Add `getRadius: [this.pointScale, this.gridRadius]` to `updateTriggers`.
- [ ] **Step 4: Add `map.pointScale` to the read list of the repaint effect in the page.** Check that `redrawColors` rebuilds the layer (it calls `createLayer`). If it does not, the effect must call the method that does.
- [ ] **Step 5: Run** `npm run check`. Expected: 0 errors.
- [ ] **Step 6: Propose a commit:** "Store a point size for each map block".

### Task 3: Legend tick arithmetic

**Files:**
- Create: `src/lib/components/legend/legend-ticks.ts`
- Test: `src/lib/components/legend/tests/legend-ticks.test.ts`

**Interfaces:**
- Produces:
  - `type LegendTick = { position: number; value: number | string }`. `position` runs from 0 (left) to 1 (right).
  - `numericTicks(min: number, max: number, temporal: boolean): LegendTick[]`
  - `categoryTicks(values: string[]): LegendTick[]`
  The component formats `value`; this module does not format.

- [ ] **Step 1: Write the failing tests**

```ts
it("gives 5 ticks for numbers", () =>
    expect(numericTicks(0, 100, false)).toEqual([
        { position: 0, value: 0 }, { position: 0.25, value: 25 }, { position: 0.5, value: 50 },
        { position: 0.75, value: 75 }, { position: 1, value: 100 }
    ]));
it("gives 3 ticks for dates", () =>
    expect(numericTicks(0, 1000, true).map((tick) => tick.position)).toEqual([0, 0.5, 1]));
it("gives one centred tick when min equals max", () =>
    expect(numericTicks(7, 7, false)).toEqual([{ position: 0.5, value: 7 }]));
it("keeps the order of positions when min is above max", () =>
    expect(numericTicks(10, 0, false).map((tick) => tick.value)).toEqual([10, 7.5, 5, 2.5, 0]));
it.each([[NaN, 1], [0, Infinity]])("gives no ticks for %s..%s", (min, max) =>
    expect(numericTicks(min, max, false)).toEqual([]));
it("gives the first and last category", () =>
    expect(categoryTicks(["a", "b", "c"])).toEqual([{ position: 0, value: "a" }, { position: 1, value: "c" }]));
it("gives one centred tick for one category", () =>
    expect(categoryTicks(["a"])).toEqual([{ position: 0.5, value: "a" }]));
it("gives no tick for no categories", () => expect(categoryTicks([])).toEqual([]));
```

- [ ] **Step 2: Run** `npx vitest run src/lib/components/legend/tests/legend-ticks.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement the two functions.**
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Propose a commit:** "Add the tick arithmetic of the map legend".

### Task 4: Clear backdrop on Modal

**Files:**
- Modify: `src/lib/components/modals/Modal.svelte`

**Interfaces:**
- Produces: `export let backdrop: "dim" | "clear" = "dim";` (the file uses Svelte 4 props; keep that style).

- [ ] **Step 1: Add the prop.** With `"clear"`, the backdrop gets a class that sets `background: transparent`. The click outside and Escape still close the modal.
- [ ] **Step 2: Run** `npm run check`. Expected: 0 errors.
- [ ] **Step 3: Propose a commit:** "Let a modal keep the page behind it visible".

### Task 5: Point style dialog, legend split and ticks

**Files:**
- Create: `src/lib/components/visualisation/PointStyleDialog.svelte`
- Modify: `src/lib/components/legend/Legend.svelte`
- Modify: `src/routes/visualisations/map-viewer/+page.svelte` (Legend call 305-315, opacity field 317-327, dialogs after 366)
- Modify: `src/lib/i18n/locales/en.json` (`map.pointStyle.*`)

**Interfaces:**
- Consumes: `POINT_SCALE_*`, `DEFAULT_POINT_SCALE`, `DEFAULT_OPACITY` (Task 1); `MapViewController.pointScale` (Task 2); `numericTicks`, `categoryTicks`, `LegendTick` (Task 3); `Modal` `backdrop` (Task 4).
- Produces:
  - `PointStyleDialog` props: `open` (bindable boolean), `pointScale`, `opacity`, `paletteReverse`, `colorScaleMin`, `colorScaleMax` (all bindable), `showRange: boolean`.
  - `Legend` props after the change: `colorScaleMin`, `colorScaleMax` (read only now), `autoColorScaleMin`, `autoColorScaleMax`, `palette` (bindable), `paletteReverse` (read only now), `categories`, `categoryOverflow`, `temporal`, and new `onOpenStyle: () => void`.

- [ ] **Step 1: Write `PointStyleDialog.svelte`.** Use `Modal` with `backdrop="clear"` and `title={$t("map.pointStyle.title")}`, rendered only while `open`. Follow `CoordinateColumnsDialog.svelte` for the `{#if open}` and footer pattern. Controls, in this order: size slider (shows `map.pointStyle.sizeValue`), opacity slider, Reverse checkbox, Min / Max inputs (moved from `Legend.svelte` with `numberOrNull`; only when `showRange`). Footer: Reset (sets the four values to the defaults and Min / Max to `null`) and Close.
- [ ] **Step 2: Change `Legend.svelte`.** Remove the Reverse checkbox and the range inputs. Put the palette label in a label row with a ghost icon `Button` and `SettingsIcon`, `title` and `aria-label` from `map.pointStyle.open`, `onclick={onOpenStyle}`. Copy the label row style from the Data column field of the page. Under the strip, render the ticks: a short mark and a label at `left: position * 100%`. The first label aligns left, the last right, the others centre. Format a number with `$formatNumber(value, { notation: "compact", maximumFractionDigits: 2 })`, a date with the existing `stripLabel` date format (`dateStyle: "short"` only), a category as is. Update the header comment of the file.
- [ ] **Step 3: Wire the page.** Pass `onOpenStyle={() => (isStyleOpen = true)}` to `Legend` and drop the opacity field. Render `PointStyleDialog` beside `CoordinateColumnsDialog`, bound to `map.pointScale`, `map.opacity`, `map.paletteReverse`, `map.colorScaleMin`, `map.colorScaleMax`, with `showRange={map.categoryValues === null}`.
- [ ] **Step 4: Add the four `map.pointStyle.*` keys to `en.json`.**
- [ ] **Step 5: Run** `npm run check` and `npm run lint`. Expected: 0 errors. Fix ESLint errors in the touched files. Run `npx prettier --write` only on files that lint reports.
- [ ] **Step 6: Propose commits:** the formatting first if any, then "Move the map point settings into a dialog".

### Task 6: Validation

- [ ] **Step 1: Run** `npm test`, `npm run check`, `npm run lint`. Expected: all pass.
- [ ] **Step 2: Smoke test with the Playwright MCP** on `/visualisations/map-viewer`, against a dev server the user starts:
  - The cog beside Palette opens "Point style". The map stays at full colour behind it.
  - Size, opacity, Reverse, Min and Max change the map at once.
  - Reset sets all back. Escape and a click outside close the dialog.
  - Switch block and back: each block keeps its own values.
  - A grid dataset (ERA5) at 1× still shows joined cells.
  - Ticks show for a number column, a date column and a text column.
- [ ] **Step 3: Check that the table explorer and chart explorer still open the same query** (no regression in the handoff).
