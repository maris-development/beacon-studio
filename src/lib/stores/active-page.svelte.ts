export type PageId = "workbench" | "map" | "table" | "chart";

export interface ActivePage {
    page: PageId;
    // Typed unknown so this store imports no component.
    workspace: unknown;
    // The page applies a display state of one block to its visible view.
    applyView?: (blockId: string, view: unknown) => void;
}

let active: ActivePage | null = $state.raw(null);

/** Registers the mounted page. The returned function clears it if still current. */
export function setActivePage(entry: ActivePage): () => void {
    active = entry;
    return () => {
        if (active === entry) active = null;
    };
}

export function getActivePage(): ActivePage | null {
    return active;
}
