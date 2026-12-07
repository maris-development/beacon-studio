<!--
 QueryWorkbench — the combined query builder + visualiser.

 Owns the single QueryWorkspace and lays out the always-visible top section:
     [A] action bar + [B] query blocks (selector-block)
 then a Build | Visualise mode switch whose content is the builder or the viewer.
 A + B stay visible in both modes.
-->

<script lang="ts">
    import { onMount } from "svelte";
    import QuerySelectorHeader from "./QuerySelectorHeader.svelte";
    import QueryWorkbenchPanes from "./QueryWorkbenchPanes.svelte";
    import { page } from "$app/state";
    import { QueryWorkspace } from "./QueryWorkspace.svelte";
    import { resolveUrlQuery } from "@/stores/query-library";
    import { getDefaultQueryActions } from "./QueryActions";
    import { replaceState } from "$app/navigation";
    import { resolve } from "$app/paths";
    import { SHARE_LINK_PATH } from "@/stores/stored-query";
    import { setActivePage } from "@/stores/active-page.svelte";

    const workspace = $state(new QueryWorkspace());

    onMount(() => {
        const clearPage = setActivePage({ page: "workbench", workspace });
        const resolved = resolveUrlQuery(page.url);

        workspace.openFromUrl(resolved);

        if (resolved.containsQueryParam) {
            queueMicrotask(() => {
                replaceState(resolve(SHARE_LINK_PATH), page.state);
            });
        }

        return () => {
            clearPage();
            workspace.destroy();
        };
    });

    // const status = $derived(workspace.statusFor(workspace.activeBlock));

    const queryActions = $derived(getDefaultQueryActions(workspace));
</script>

<div class="workbench">
    <QuerySelectorHeader {workspace} {queryActions} />

    <QueryWorkbenchPanes {workspace} {queryActions} />
</div>

<style lang="scss">
    .workbench {
        flex: 1 0 auto;
        display: flex;
        flex-direction: column;
        gap: 1rem;
    }
</style>
