# Point style dialog for the map viewer

## Intent
The map panel holds too many controls. Move the point settings into a dialog, and make the legend strip readable with tick marks.

## Goals
- Add a cog button beside the **Palette** label. It looks like the cog beside **Data column**.
- The cog opens the **Point style** dialog. It holds point size, opacity, Reverse, and Min / Max.
- The legend strip shows tick marks with value labels under it.

## Scope of the values
- All values are per query block, in `view.map` (`MapViewState`). No global setting.
- They stay out of the query and the cache key. A share link does not carry them.

## Non-goals
- No change to the chart explorer colour bar.
- No pixel-exact point size. The grid rule (cells join into one field) stays.

## Approaches
- **A2 (picked):** a live dialog on `Modal.svelte` with a clear backdrop. Each change paints the map at once, and the map stays at full colour behind the dialog.
- A1: a live dialog on the normal dimmed backdrop. Rejected: the dim hides the effect of size and opacity.
- B: a draft with Apply / Cancel, like `CoordinateColumnsDialog`. Rejected: size and opacity need trial and error, so each try would need a close.
- C: a popover. Rejected: the user asked for a modal, and the panel is narrow.

## Design

### Modal
- `Modal.svelte` gets an optional prop `backdrop: "dim" | "clear"`, default `"dim"`.
- `"clear"` makes the backdrop transparent. A click outside still closes the dialog. Escape still closes it.
- Other callers do not change.

### Point style dialog
- New file `src/lib/components/visualisation/PointStyleDialog.svelte`, on `Modal` with `backdrop="clear"`.
- Controls, in this order:
  1. Point size: a slider, 0.25× to 4×, step 0.25, default 1×.
  2. Opacity: the current slider (0.1 to 1, step 0.05), moved from the page.
  3. Reverse: the current checkbox, moved from `Legend.svelte`.
  4. Min / Max: the current inputs, moved from `Legend.svelte`. Empty means auto. Hidden for a text column, as now.
- Each control writes to the controller at once. No draft.
- Footer: **Reset** (size 1×, opacity 1, Reverse off, Min / Max auto) and **Close**.
- The page renders the dialog as a sibling of `CoordinateColumnsDialog`, outside the panel.

### Point size
- New state `pointScale` on `MapViewController`, default 1.
- `createLayer` multiplies the radius by `pointScale`. Scattered points: also multiply `radiusMinPixels` and `radiusMaxPixels`. Grid cells: multiply the radius only.
- New optional field `MapViewState.pointScale`. A missing value reads as 1. This is a UI state, so it needs no migration.
- Add `pointScale` to the repaint effect in the page and to the layer `updateTriggers`.

### Legend
- `Legend.svelte` keeps the label row, the palette picker and the strip. Reverse and Min / Max leave it.
- The cog sits in the label row beside **Palette**. `Legend` gets an `onOpenStyle` callback prop.
- Tick marks under the strip:
  - Numbers: 5 ticks at 0, 25, 50, 75 and 100 % of the range. Compact labels (`1.2k`) through `$formatNumber` with `notation: "compact"`.
  - Dates: 3 ticks (min, middle, max), short date.
  - Text columns: 2 ticks, the first and the last value.
  - The first label aligns left, the last aligns right, the others center on their tick.
- The hover value of each block stays.
- Tick positions and labels come from a pure function in `legend-defaults.ts` (or a new `legend-ticks.ts`), with a unit test.

### Strings
- New catalog keys in `en.json`: the cog title, the dialog title "Point style", "Point size", "Reset". Reuse the current keys for opacity, Reverse, Min and Max.

## Left to the builder
- The exact tick mark style (line height, colour token).
- Whether the tick function goes in `legend-defaults.ts` or a new file.
