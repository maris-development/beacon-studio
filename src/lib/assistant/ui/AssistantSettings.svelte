<script lang="ts">
    import { onMount } from "svelte";
    import Button from "@/components/buttons/Button.svelte";
    import { Checkbox } from "@/components/ui/checkbox";
    import { InfoTip } from "@/components/ui/info-tip";
    import { Label } from "@/components/ui/label";
    import { testConnection, type ConnectionReport } from "../core/connection-test";
    import { assistantT } from "../i18n";
    import { assistantConfig, providerFromConfig, updateConfig } from "../state/provider-config";
    import ConnectionFields from "./ConnectionFields.svelte";
    import PermissionList from "./PermissionList.svelte";
    import TokenField from "./TokenField.svelte";

    let { onConnected, onHelp }: { onConnected: () => void; onHelp: () => void } = $props();

    const CHECK_MARKS = {
        true: { glyph: "✓", cls: "ok" },
        false: { glyph: "✗", cls: "bad" },
        null: { glyph: "–", cls: "unknown" }
    };

    const CHECKS = ["reached", "modelFound", "toolsWork"] as const;

    let report: ConnectionReport | null = $state(null);
    let testFailed = $state(false);
    let testing = $state(false);
    let testController: AbortController | null = null;

    const config = $derived($assistantConfig);

    const corsLine = $derived.by(() => {
        const here = window.location.origin;
        if (config.preset === "ollama") {
            return $assistantT("settings.test.cors.ollama", {
                command: `OLLAMA_ORIGINS=${here}`
            });
        }
        if (config.preset === "lmstudio") {
            return $assistantT("settings.test.cors.lmstudio");
        }
        return $assistantT("settings.test.cors.custom", { origin: here });
    });

    onMount(() => () => testController?.abort());

    function resetTest() {
        testController?.abort();
        report = null;
        testFailed = false;
        testing = false;
    }

    async function runTest() {
        if (testing) {
            return;
        }
        const own = new AbortController();
        testController = own;
        testing = true;
        report = null;
        testFailed = false;
        try {
            const provider = providerFromConfig(config);
            const result = await testConnection(provider, config.model, own.signal);
            if (own.signal.aborted) {
                return;
            }
            report = result;
            if (result.problem === null && result.toolsWork === true) {
                onConnected();
            }
        } catch {
            if (own.signal.aborted) {
                return;
            }
            testFailed = true;
        } finally {
            if (testController === own) {
                testing = false;
            }
        }
    }
</script>

<div class="settings">
    <ConnectionFields onChange={resetTest} />

    <TokenField />

    <div class="field">
        <div class="row">
            <Button
                variant="outline"
                size="sm"
                disabled={testing || config.baseUrl.trim() === "" || config.model.trim() === ""}
                onclick={runTest}
            >
                {#if testing}
                    {$assistantT("settings.test.running")}
                {:else}
                    {$assistantT("settings.test.button")}
                {/if}
            </Button>
        </div>
        <div aria-live="polite">
            {#if testFailed}
                <p class="note bad">{$assistantT("settings.test.failed")}</p>
            {/if}
            {#if report}
                <ul class="report">
                    {#each CHECKS as check (check)}
                        {@const mark = CHECK_MARKS[`${report[check]}`]}
                        <li class={mark.cls}>
                            <span class="mark" aria-hidden="true">{mark.glyph}</span>
                            {$assistantT(`settings.test.${check}`)}
                        </li>
                    {/each}
                </ul>
                {#if report.problem}
                    <p class="note bad">
                        {$assistantT(`settings.test.problem.${report.problem}`)}
                    </p>
                    {#if report.problem === "network"}
                        <p class="note">{corsLine}</p>
                        <div class="row">
                            <Button variant="link" size="sm" onclick={onHelp}>
                                {$assistantT("settings.test.help")}
                            </Button>
                        </div>
                    {/if}
                {/if}
            {/if}
        </div>
    </div>

    <PermissionList />

    <div class="check">
        <Checkbox
            id="assistant-stream"
            checked={config.stream}
            onCheckedChange={(value) => updateConfig({ stream: value })}
        />
        <Label for="assistant-stream">{$assistantT("settings.stream.label")}</Label>
        <InfoTip label={$assistantT("settings.info")} text={$assistantT("settings.stream.info")} />
    </div>
</div>

<style lang="scss">
    .settings {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 1rem;
        min-height: 0;
        padding: 0.75rem;
        overflow-y: auto;
    }

    .field {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
    }

    .row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
    }

    .check {
        display: flex;
        align-items: center;
        gap: 0.5rem;

        :global(label) {
            font-size: var(--font-size-sm);
            line-height: 1.25;
        }
    }

    .note {
        margin: 0;
        font-size: var(--font-size-xs);
        color: var(--muted-foreground);

        &.bad {
            color: var(--destructive);
        }
    }

    .report {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        margin: 0;
        padding: 0;
        font-size: var(--font-size-sm);
        list-style: none;

        li {
            display: flex;
            gap: 0.5rem;

            &.ok .mark {
                color: var(--primary);
            }

            &.bad .mark {
                color: var(--destructive);
            }

            &.unknown {
                color: var(--muted-foreground);
            }
        }

        .mark {
            width: 1rem;
            text-align: center;
        }
    }
</style>
