<script lang="ts">
    import { onMount } from "svelte";
    import Button from "@/components/buttons/Button.svelte";
    import { Input } from "@/components/ui/input";
    import { Label } from "@/components/ui/label";
    import * as Select from "@/components/ui/select";
    import { assistantT } from "../i18n";
    import {
        assistantConfig,
        PRESET_IDS,
        PRESET_URLS,
        providerFromConfig,
        updateConfig,
        type PresetId
    } from "../state/provider-config";

    // Runs when the preset or the base URL changes, so the caller can drop its old test result.
    let { onChange }: { onChange: () => void } = $props();

    let models: string[] = $state([]);
    let modelsState: "idle" | "loading" | "failed" | "empty" = $state("idle");
    let modelsController: AbortController | null = null;

    const config = $derived($assistantConfig);

    onMount(() => () => modelsController?.abort());

    function resetModels() {
        modelsController?.abort();
        models = [];
        modelsState = "idle";
    }

    function onPreset(value: string) {
        const preset = value as PresetId;
        const url = PRESET_URLS[preset];
        resetModels();
        onChange();
        if (url === "") {
            updateConfig({ preset });
        } else {
            updateConfig({ preset, baseUrl: url });
        }
    }

    function onBaseUrl(event: Event) {
        resetModels();
        onChange();
        updateConfig({ baseUrl: (event.currentTarget as HTMLInputElement).value });
    }

    function onModel(event: Event) {
        updateConfig({ model: (event.currentTarget as HTMLInputElement).value });
    }

    function pickModel(value: string) {
        updateConfig({ model: value });
    }

    async function loadModels() {
        if (modelsState === "loading") {
            return;
        }
        modelsController?.abort();
        const own = new AbortController();
        modelsController = own;
        modelsState = "loading";
        try {
            const provider = providerFromConfig(config);
            const list = await provider.listModels(own.signal);
            if (own.signal.aborted) {
                return;
            }
            models = list;
            if (list.length === 0) {
                modelsState = "empty";
            } else {
                modelsState = "idle";
            }
        } catch {
            if (own.signal.aborted) {
                return;
            }
            models = [];
            modelsState = "failed";
        }
    }
</script>

<div class="field">
    <Label for="assistant-preset">{$assistantT("settings.preset.label")}</Label>
    <Select.Root type="single" value={config.preset} onValueChange={onPreset}>
        <Select.Trigger id="assistant-preset" class="w-full">
            {$assistantT(`settings.preset.${config.preset}`)}
        </Select.Trigger>
        <Select.Content>
            <Select.Group>
                {#each PRESET_IDS as preset (preset)}
                    <Select.Item value={preset} label={$assistantT(`settings.preset.${preset}`)}>
                        {$assistantT(`settings.preset.${preset}`)}
                    </Select.Item>
                {/each}
            </Select.Group>
        </Select.Content>
    </Select.Root>
</div>

<div class="field">
    <Label for="assistant-base-url">{$assistantT("settings.baseUrl.label")}</Label>
    <Input
        id="assistant-base-url"
        type="text"
        autocomplete="off"
        spellcheck={false}
        placeholder={$assistantT("settings.baseUrl.placeholder")}
        value={config.baseUrl}
        oninput={onBaseUrl}
    />
</div>

<div class="field">
    <Label for="assistant-model">{$assistantT("settings.model.label")}</Label>
    <Input
        id="assistant-model"
        type="text"
        autocomplete="off"
        spellcheck={false}
        placeholder={$assistantT("settings.model.placeholder")}
        value={config.model}
        oninput={onModel}
    />
    <div class="row">
        <Button
            variant="outline"
            size="sm"
            disabled={modelsState === "loading" || config.baseUrl.trim() === ""}
            onclick={loadModels}
        >
            {#if modelsState === "loading"}
                {$assistantT("settings.model.loading")}
            {:else}
                {$assistantT("settings.model.load")}
            {/if}
        </Button>
    </div>
    {#if models.length > 0}
        <Select.Root type="single" value="" onValueChange={pickModel}>
            <Select.Trigger class="w-full" aria-label={$assistantT("settings.model.pick")}>
                {$assistantT("settings.model.pick")}
            </Select.Trigger>
            <Select.Content>
                <Select.Group>
                    {#each models as model (model)}
                        <Select.Item value={model} label={model}>{model}</Select.Item>
                    {/each}
                </Select.Group>
            </Select.Content>
        </Select.Root>
    {/if}
    {#if modelsState === "failed"}
        <p class="note bad" role="status">{$assistantT("settings.model.failed")}</p>
    {:else if modelsState === "empty"}
        <p class="note" role="status">{$assistantT("settings.model.empty")}</p>
    {/if}
</div>

<style lang="scss">
    .field {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;

        :global(label) {
            font-size: var(--font-size-sm);
        }
    }

    .row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
    }

    .note {
        margin: 0;
        font-size: var(--font-size-xs);
        color: var(--muted-foreground);

        &.bad {
            color: var(--destructive);
        }
    }
</style>
