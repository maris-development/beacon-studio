<script lang="ts">
    import * as ApacheArrow from "apache-arrow";
    import Cookiecrumb from "@/components/cookiecrumb/CookieCrumb.svelte";
    import { onMount, untrack } from "svelte";
    import { page } from "$app/state";
    import { Utils, VirtualPaginationArrowTableData } from "@/utils";
    import { addToast } from "@/stores/toasts";
    import { describeQuery, track } from "@/telemetry";
    import type { BeaconNode } from "@/beacon-api/types";
    import type { RunQuery } from "@/query/run-query";
    import { isAbortError, queryStore, type DatasetEntry } from "@/stores/query-store.svelte";
    import DataTable from "@/components/visualisation/DataTable.svelte";
    import type { Column, SortDirection } from "@/util-types";
    import { resolveUrlQuery } from "@/stores/query-library";
    import QuerySelectorHeader from "@/components/query-builder/QuerySelectorHeader.svelte";
    import { QueryWorkspace } from "@/components/query-builder/QueryWorkspace.svelte";
    import type { StoredQuery } from "@/stores/stored-query";
    import { getDefaultQueryActions } from "@/components/query-builder/QueryActions";
    import { Input } from "@/components/ui/input";
    import { setActivePage } from "@/stores/active-page.svelte";
    import { settings } from "@/stores/settings";
    import { t } from "@/i18n";

    let entry = $state.raw<DatasetEntry | null>(null);
    let table: ApacheArrow.Table | null = $derived(entry?.table ?? null);
    let queryDurationMs: number | null = $derived(entry?.duration ?? 0);

    let virtualPaginationData: VirtualPaginationArrowTableData =
        new VirtualPaginationArrowTableData();
    let columns: Column[] = $state([]);
    let displayRows: Record<string, string | null>[] = $state([]); //currently displayed rows

    let totalRows: number = $state(0);
    let pageIndex: number = $state(Number(page.url.searchParams.get("page") ?? "1"));
    let offset = $state(0);
    let pageSize: number = $state(30);
    let isLoading = $state(true);

    const workspace = $state(new QueryWorkspace());

    onMount(() => {
        const clearPage = setActivePage({ page: "table", workspace });
        // A deep-link opens one more block. `?q=` comes from "open in workbench"
        // and brings the saved builder state. `?query=` comes from a share link.
        workspace.openFromUrl(resolveUrlQuery(page.url));

        return () => {
            clearPage();
            workspace.destroy();
        };
    });

    const queryActions = $derived(getDefaultQueryActions(workspace));

    // `workspace.activeBlock` is a new object on every write to the block
    // collection — including our own `markBlockRun` below. Tracking that object
    // (or `resultQuery` derived from it) as an effect dependency would re-fire
    // the effect after every run, forever. Track primitives instead: the block id
    // and a content key for the query: the compiled query, or the SQL text.
    const activeBlockId = $derived(workspace.activeBlockId);
    const resultQuery: RunQuery | null = $derived(
        QueryWorkspace.resultQueryOf(workspace.activeBlock)
    );
    const queryKey = $derived(resultQuery ? JSON.stringify(resultQuery) : null);

    // The node of the active block. A block owns its node, so a switch of block
    // switches the node. The URL is a primitive, so the run effect below can track
    // it. It is null while the block names no node, and while the node list
    // holds no node for its ref. The effect then runs nothing.
    //
    // The URL also belongs in the run key. A user can add a node that a share link
    // asked for. The query must then run, with no other change to the block.
    const activeNodeUrl = $derived(workspace.activeNode?.url ?? null);

    let lastRunKey: string | null = $state(null);
    /**
     * The query that the safeguard stopped last. It keeps the warning to one
     * toast: this effect writes `lastRunKey`, which makes it run a second time.
     */
    let lastBlockedKey: string | null = $state(null);

    // The safeguard blocks a query with no filter. It belongs in the run key, so
    // the query runs after the user turns the safeguard off.
    const requireFilters = $derived($settings.requireQueryFilters);

    // The number of the newest run of this page. The store runs one query at a
    // time, so a new run stops the run in flight. That older run rejects after the
    // newer one set the spinner, and must therefore reset nothing.
    let latestRun = 0;

    // Re-run only when the selected block, or its compiled query content, actually changes.
    $effect(() => {
        const blockId = activeBlockId;
        const key = queryKey;
        const nodeUrl = activeNodeUrl;

        if (!blockId || !key || !nodeUrl) {
            entry = null;
            columns = [];
            displayRows = [];
            totalRows = 0;
            isLoading = false;
            lastRunKey = null;
            return;
        }

        // The safeguard stops a query with no filter. Show nothing, and run nothing.
        // The run key stays empty, so a revert of the edit runs the query again.
        // A SQL block also gets the read-only check here.
        const blocked = QueryWorkspace.blockReason(
            untrack(() => workspace.activeBlock),
            requireFilters
        );
        if (blocked) {
            const blockedKey = `${blockId}:${nodeUrl}:${key}`;
            if (blockedKey !== lastBlockedKey) {
                lastBlockedKey = blockedKey;
                addToast({ type: "warning", key: blocked.key, values: blocked.values });
            }

            entry = null;
            columns = [];
            displayRows = [];
            totalRows = 0;
            isLoading = false;
            lastRunKey = null;
            return;
        }

        lastBlockedKey = null;

        const runKey = `${blockId}:${nodeUrl}:${key}:${requireFilters}`;
        if (runKey === lastRunKey) return;
        lastRunKey = runKey;

        // Read the live block/query untracked: we only want blockId+key above to
        // drive re-runs, not every downstream write this triggers.
        const { block, query, node } = untrack(() => ({
            block: workspace.activeBlock,
            query: resultQuery,
            node: workspace.activeNode
        }));
        if (!block || !query || !node) return;

        // Show a cached result at once if the block already has one.
        entry = queryStore.peekByKey(block.datasetKey) ?? null;
        if (entry) prepareTableForDisplay();

        executeAndDisplayQuery(block, query, node);
    });

    async function executeAndDisplayQuery(block: StoredQuery, query: RunQuery, node: BeaconNode) {
        const token = workspace.beginBlockRun(block.id);
        latestRun = token;
        isLoading = true;

        try {
            const result = await queryStore.ensure(query, node, block.id);

            entry = result;
            workspace.markBlockRun(block.id, result.rowCount);

            const readyAt = performance.now();

            // An empty result is a view as well. The map and the chart report it too,
            // so the counts of the three stay comparable.
            const reportVisualise = () =>
                track("query.visualise", {
                    nodeHost: node.url,
                    rowCount: result.rowCount,
                    queryId: result.queryId,
                    props: {
                        ...describeQuery(query),
                        kind: "table",
                        tier: result.stats?.tier,
                        renderMs: Math.round(performance.now() - readyAt)
                    }
                });

            if (result.rowCount === 0) {
                isLoading = false;
                columns = [];
                displayRows = [];
                totalRows = 0;
                reportVisualise();
                addToast({
                    type: "info",
                    key: "visualisation.toast.noData"
                });
                return;
            }

            prepareTableForDisplay();
            reportVisualise();
        } catch (error) {
            workspace.endBlockRun(block.id, token);
            if (latestRun === token) isLoading = false;

            // The app runs one query at a time. A newer run stopped this one, so it
            // is no error.
            if (isAbortError(error)) return;

            console.error("Failed to execute query:", error);
            addToast({
                type: "error",
                key: "visualisation.toast.queryFailed",
                message: error.message
            });
        }
    }

    function prepareTableForDisplay() {
        if (!table) {
            addToast({
                type: "error",
                key: "table.toast.noData"
            });
            return;
        }

        totalRows = table.numRows;
        virtualPaginationData.setData(table);

        columns = table.schema.fields.map((field) => ({
            key: field.name,
            header: Utils.ucfirst(field.name),
            sortable: field.typeId != ApacheArrow.Type.Struct // Disable sorting for geometry columns
        }));

        getPage();
    }

    function onPageChange(newPageIndex: number) {
        pageIndex = newPageIndex;
        getPage();
    }

    async function onChangeSort(columnKey: string, direction: SortDirection) {
        if (!entry) return;

        // console.log('Sorting by', columnKey, 'in', direction, 'order');

        displayRows = [];
        isLoading = true;

        try {
            const sortedTable = await queryStore.sort(entry, columnKey, direction);

            virtualPaginationData.setData(sortedTable);

            getPage();
        } catch (error) {
            console.error("Error sorting table:", error);
            addToast({
                type: "error",
                key: "table.toast.sortFailed",
                message: error.message
            });
        }
    }

    function getPage() {
        offset = (pageIndex - 1) * pageSize;

        const data = virtualPaginationData.getPageData(offset, pageSize);

        setData(data);

        Utils.setPageUrlParameter(pageIndex);
    }

    function setData(fields: Record<string, string | null>[]) {
        displayRows = fields;

        isLoading = false;
    }
</script>

<svelte:head>
    <title>{$t("app.pageTitle", { page: $t("table.title") })}</title>
</svelte:head>

<Cookiecrumb
    crumbs={[
        { label: $t("visualisation.title"), href: "/visualisations" },
        { label: $t("table.title"), href: "/visualisations/table-explorer" }
    ]}
/>

<div class="page-wrapper">
    <QuerySelectorHeader {workspace} {queryActions} view="table" />

    <div class="view-body">
        <div class="content page-container">
            {#if !resultQuery}
                <p>{$t("table.selectQuery")}</p>
            {:else}
                <div class="top-bar">
                    <p>
                        {#if table?.numRows == null}
                            {$t("visualisation.loadingRows")}
                        {:else}
                            {$t("visualisation.rowsSelected", {
                                count: table.numRows,
                                duration: Utils.formatSecondsToReadableTime(queryDurationMs / 1000)
                            })}
                        {/if}
                    </p>

                    <div class="page-size-input">
                        <label for="page-size">{$t("table.rowsPerPage")}</label>
                        <Input
                            id="page-size"
                            type="number"
                            min="10"
                            step="10"
                            bind:value={pageSize}
                            onchange={() => {
                                pageIndex = 1;
                                getPage();
                            }}
                        />
                    </div>
                </div>

                <DataTable
                    {onPageChange}
                    {onChangeSort}
                    {columns}
                    rows={displayRows}
                    {totalRows}
                    {pageSize}
                    {pageIndex}
                    {isLoading}
                />
            {/if}
        </div>
    </div>
</div>

<style lang="scss">
    .page-wrapper {
        flex-grow: 1;
        min-height: 0;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 1rem;
        padding: 1rem;
    }

    .view-body {
        flex-grow: 1;
        min-height: 0;
        min-width: 0;
        display: flex;
        flex-direction: row;
        gap: 1rem;

        .content.page-container {
            flex-grow: 1;
            min-height: 0;
            min-width: 0;

            display: flex;
            flex-direction: column;

            .top-bar {
                display: flex;
                justify-content: space-between;
                align-items: center;
                margin-bottom: 0.5rem;
            }
        }
    }
</style>
