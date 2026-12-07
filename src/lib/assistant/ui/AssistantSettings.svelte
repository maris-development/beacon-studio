<script lang="ts">
    import { onMount, tick } from "svelte";
    import Button from "@/components/buttons/Button.svelte";
    import { Checkbox } from "@/components/ui/checkbox";
    import { InfoTip } from "@/components/ui/info-tip";
    import { Input } from "@/components/ui/input";
    import { Label } from "@/components/ui/label";
    import * as Select from "@/components/ui/select";
    import { resolveLocale } from "@/i18n";
    import { settings } from "@/stores/settings";
    import { testConnection, type ConnectionReport } from "../core/connection-test";
    import { createProvider } from "../core/provider";
    import { assistantT } from "../i18n";
    import {
        assistantConfig,
        PRESET_URLS,
        updateConfig,
        type AssistantPermissions,
        type PresetId
    } from "../state/config";
    import { clearToken, getToken, isRemembered, restoreToken, setToken } from "../state/key-store";
    import { assistantWindow } from "../state/window";

    const PRESETS: PresetId[] = ["ollama", "lmstudio", "openrouter", "custom"];

    const PERMISSIONS: (keyof AssistantPermissions)[] = [
        "descriptions",
        "statistics",
        "rows",
        "sql",
        "count",
        "ownLanguage"
    ];

    let tokenInput = $state("");
    let remember = $state(false);
    let tokenVersion = $state(0);
    let tokenFailed = $state(false);

    let models: string[] = $state([]);
    let modelsState: "idle" | "loading" | "failed" | "empty" = $state("idle");

    let report: ConnectionReport | null = $state(null);
    let testFailed = $state(false);
    let testing = $state(false);
    let controller: AbortController | null = null;
    let modelsController: AbortController | null = null;

    const config = $derived($assistantConfig);

    // Null unless the base URL is a valid http or https URL.
    const origin = $derived.by(() => {
        try {
            const url = new URL(config.baseUrl.trim());
            if (url.protocol === "http:" || url.protocol === "https:") {
                return url.origin;
            }
        } catch {
            // An invalid URL has no origin.
        }
        return null;
    });

    const tokenSaved = $derived.by(() => {
        void tokenVersion;
        return getToken(config.baseUrl) !== null;
    });

    const uiLocale = $derived(resolveLocale($settings.language));

    const languageName = $derived.by(() => {
        try {
            return new Intl.DisplayNames([uiLocale], { type: "language" }).of(uiLocale) ?? uiLocale;
        } catch {
            return uiLocale;
        }
    });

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

    onMount(() => {
        void (async () => {
            await restoreToken();
            remember = await isRemembered();
            tokenVersion++;
        })();
        return () => {
            controller?.abort();
            modelsController?.abort();
        };
    });

    function resetChecks() {
        controller?.abort();
        modelsController?.abort();
        report = null;
        testFailed = false;
        testing = false;
        models = [];
        modelsState = "idle";
    }

    function onPreset(value: string) {
        const preset = value as PresetId;
        const url = PRESET_URLS[preset];
        resetChecks();
        if (url === "") {
            updateConfig({ preset });
        } else {
            updateConfig({ preset, baseUrl: url });
        }
        tokenVersion++;
    }

    function onBaseUrl(event: Event) {
        resetChecks();
        updateConfig({ baseUrl: (event.currentTarget as HTMLInputElement).value });
        tokenVersion++;
    }

    function onModel(event: Event) {
        updateConfig({ model: (event.currentTarget as HTMLInputElement).value });
    }

    function pickModel(value: string) {
        updateConfig({ model: value });
    }

    function setPermission(key: keyof AssistantPermissions, value: boolean) {
        updateConfig({ permissions: { ...config.permissions, [key]: value } });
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
            const provider = createProvider({
                baseUrl: config.baseUrl,
                model: config.model,
                token: getToken(config.baseUrl),
                stream: config.stream
            });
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

    async function saveToken() {
        tokenFailed = false;
        try {
            await setToken(config.baseUrl, tokenInput, remember);
            tokenInput = "";
        } catch {
            tokenFailed = true;
        }
        tokenVersion++;
    }

    async function removeToken() {
        tokenFailed = false;
        await clearToken();
        tokenInput = "";
        tokenVersion++;
    }

    async function onRemember(value: boolean) {
        remember = value;
        const saved = getToken(config.baseUrl);
        if (saved === null) {
            // A vault entry of another origin must not return after a reload.
            if (!value) {
                await clearToken();
                tokenVersion++;
            }
            return;
        }
        tokenFailed = false;
        try {
            await setToken(config.baseUrl, saved, value);
        } catch {
            tokenFailed = true;
        }
        tokenVersion++;
    }

    async function runTest() {
        if (testing) {
            return;
        }
        const own = new AbortController();
        controller = own;
        testing = true;
        report = null;
        testFailed = false;
        try {
            const provider = createProvider({
                baseUrl: config.baseUrl,
                model: config.model,
                token: getToken(config.baseUrl),
                stream: config.stream
            });
            const result = await testConnection(provider, config.model, own.signal);
            if (own.signal.aborted) {
                return;
            }
            report = result;
            if (result.problem === null && result.toolsWork === true) {
                const dialog = document.activeElement?.closest("[data-assistant-panel]") ?? null;
                const hadFocus = dialog !== null && dialog.contains(document.activeElement);
                assistantWindow.update((state) => ({ ...state, view: "chat" }));
                if (hadFocus) {
                    await tick();
                    dialog?.querySelector("textarea")?.focus();
                }
            }
        } catch {
            if (own.signal.aborted) {
                return;
            }
            testFailed = true;
        } finally {
            if (controller === own) {
                testing = false;
            }
        }
    }

    function mark(value: boolean | null): string {
        if (value === true) {
            return "✓";
        }
        if (value === false) {
            return "✗";
        }
        return "–";
    }

    function stateOf(value: boolean | null): string {
        if (value === true) {
            return "ok";
        }
        if (value === false) {
            return "bad";
        }
        return "unknown";
    }
</script>

<div class="settings">
    <div class="field">
        <Label for="assistant-preset">{$assistantT("settings.preset.label")}</Label>
        <Select.Root type="single" value={config.preset} onValueChange={onPreset}>
            <Select.Trigger id="assistant-preset" class="w-full">
                {$assistantT(`settings.preset.${config.preset}`)}
            </Select.Trigger>
            <Select.Content>
                <Select.Group>
                    {#each PRESETS as preset (preset)}
                        <Select.Item
                            value={preset}
                            label={$assistantT(`settings.preset.${preset}`)}
                        >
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

    <div class="field">
        <Label for="assistant-token">{$assistantT("settings.token.label")}</Label>
        <div class="row">
            <Input
                id="assistant-token"
                type="password"
                autocomplete="off"
                placeholder={$assistantT("settings.token.placeholder")}
                bind:value={tokenInput}
            />
            <Button
                variant="outline"
                size="sm"
                disabled={tokenInput.trim() === "" || origin === null}
                onclick={saveToken}
            >
                {$assistantT("settings.token.save")}
            </Button>
        </div>
        {#if tokenSaved}
            <div class="row saved">
                <span class="note">{$assistantT("settings.token.saved")}</span>
                <Button variant="ghost" size="sm" onclick={removeToken}>
                    {$assistantT("settings.token.remove")}
                </Button>
            </div>
        {/if}
        {#if tokenFailed}
            <p class="note bad" role="status">{$assistantT("settings.token.failed")}</p>
        {/if}
        <p class="note">
            {#if origin === null}
                {$assistantT("settings.token.invalidUrl")}
            {:else if remember}
                {$assistantT("settings.token.remembered")}
            {:else}
                {$assistantT("settings.token.session", { origin })}
            {/if}
        </p>
        <div class="check">
            <Checkbox id="assistant-remember" checked={remember} onCheckedChange={onRemember} />
            <Label for="assistant-remember">{$assistantT("settings.token.remember")}</Label>
        </div>
    </div>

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
                    <li class={stateOf(report.reached)}>
                        <span class="mark" aria-hidden="true">{mark(report.reached)}</span>
                        {$assistantT("settings.test.reached")}
                    </li>
                    <li class={stateOf(report.modelFound)}>
                        <span class="mark" aria-hidden="true">{mark(report.modelFound)}</span>
                        {$assistantT("settings.test.modelFound")}
                    </li>
                    <li class={stateOf(report.toolsWork)}>
                        <span class="mark" aria-hidden="true">{mark(report.toolsWork)}</span>
                        {$assistantT("settings.test.toolsWork")}
                    </li>
                </ul>
                {#if report.problem}
                    <p class="note bad">
                        {$assistantT(`settings.test.problem.${report.problem}`)}
                    </p>
                    {#if report.problem === "network"}
                        <p class="note">{corsLine}</p>
                    {/if}
                {/if}
            {/if}
        </div>
    </div>

    <fieldset class="permissions">
        <legend>{$assistantT("settings.permissions.title")}</legend>
        {#each PERMISSIONS as key (key)}
            {#if key !== "ownLanguage" || uiLocale !== "en"}
                <div class="permission">
                    <div class="check">
                        <Checkbox
                            id={`assistant-permission-${key}`}
                            checked={config.permissions[key]}
                            onCheckedChange={(value) => setPermission(key, value)}
                        />
                        <Label for={`assistant-permission-${key}`}>
                            {$assistantT(`settings.permissions.${key}.label`, {
                                language: languageName
                            })}
                        </Label>
                        <InfoTip
                            label={$assistantT("settings.info")}
                            text={$assistantT(`settings.permissions.${key}.info`)}
                        />
                    </div>
                    {#if key === "ownLanguage"}
                        <p class="note">{$assistantT("settings.permissions.ownLanguage.hint")}</p>
                    {/if}
                </div>
            {/if}
        {/each}
    </fieldset>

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

        :global(label) {
            font-size: var(--font-size-sm);
        }
    }

    .row {
        display: flex;
        align-items: center;
        gap: 0.5rem;

        &.saved {
            justify-content: space-between;
        }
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

    .permissions {
        display: flex;
        flex-direction: column;
        gap: 0.625rem;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;

        legend {
            margin-bottom: 0.5rem;
            padding: 0;
            font-size: var(--font-size-sm);
            font-weight: 600;
        }
    }

    .permission {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
    }
</style>
