import { get } from "svelte/store";
import { persisted } from "svelte-local-storage-store";

/** UI state: the collapse choice of the user on a wide viewport. */
export const sidebarCollapsed = persisted<boolean>("beacon-studio.sidebar.collapsed", true);

/** The stored choice. A value that is not a boolean reads as the default (collapsed). */
export function storedSidebarCollapsed(): boolean {
    return get(sidebarCollapsed) !== false;
}
