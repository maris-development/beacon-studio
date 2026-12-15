<script lang="ts">
    import { get } from "svelte/store";
    import Button from "@/components/buttons/Button.svelte";
    import { saveBlob } from "@/components/sql-editor/save-blob";
    import * as Dialog from "@/components/ui/dialog";
    import { Input } from "@/components/ui/input";
    import { Label } from "@/components/ui/label";
    import { caddyfile, isLocalUrl, PROXY_PORT, proxyTarget } from "../core/caddy-proxy";
    import { assistantT } from "../i18n";
    import { assistantConfig, updateConfig, type PresetId } from "../state/provider-config";

    let { open = $bindable(false) }: { open?: boolean } = $props();

    const MODES = ["local", "cors", "proxy"] as const;
    type Mode = (typeof MODES)[number];

    const EXAMPLE_UPSTREAM = "https://api.example.org";

    const origin = window.location.origin;
    const studioUsesHttps = window.location.protocol === "https:";

    // Commands are not translated: they are the same in every language.
    const commands = {
        ollamaWindows: `setx OLLAMA_ORIGINS "${origin}"`,
        ollamaMac: `launchctl setenv OLLAMA_ORIGINS "${origin}"`,
        ollamaUrl: "http://localhost:11434/v1",
        corsHeaders: [
            `Access-Control-Allow-Origin: ${origin}`,
            "Access-Control-Allow-Methods: GET, POST, OPTIONS",
            "Access-Control-Allow-Headers: Authorization, Content-Type"
        ].join("\n"),
        caddyWindows: "winget install CaddyServer.Caddy",
        caddyMac: "brew install caddy",
        caddyRun: "cd ~/Downloads\ncaddy run"
    };

    function modeOf(id: PresetId): Mode {
        if (id === "ollama" || id === "lmstudio") {
            return "local";
        }
        return "cors";
    }

    let mode: Mode = $state("local");
    let tabs: HTMLButtonElement[] = $state([]);
    let server = $state("");
    let used = $state(false);

    const target = $derived(proxyTarget(server));
    const fileText = $derived(caddyfile(origin, target?.upstream ?? EXAMPLE_UPSTREAM));

    // Each open starts on the tab that fits the chosen provider, and with its server address.
    $effect(() => {
        if (open) {
            const config = get(assistantConfig);
            mode = modeOf(config.preset);
            used = false;
            if (isLocalUrl(config.baseUrl)) {
                server = "";
            } else {
                server = config.baseUrl;
            }
        }
    });

    function downloadFile() {
        saveBlob(new Blob([fileText], { type: "text/plain" }), "Caddyfile");
    }

    function useProxy() {
        if (!target) {
            return;
        }
        updateConfig({ preset: "custom", baseUrl: target.baseUrl });
        used = true;
    }

    function onTabKey(event: KeyboardEvent, index: number) {
        let next = index;
        if (event.key === "ArrowRight") {
            next = (index + 1) % MODES.length;
        } else if (event.key === "ArrowLeft") {
            next = (index - 1 + MODES.length) % MODES.length;
        } else {
            return;
        }
        event.preventDefault();
        mode = MODES[next];
        tabs[next]?.focus();
    }
</script>

<Dialog.Root bind:open>
    <Dialog.Content class="connection-help">
        <Dialog.Header>
            <Dialog.Title>{$assistantT("help.title")}</Dialog.Title>
        </Dialog.Header>

        <div class="help">
            <p>{$assistantT("help.intro.own")}</p>
            <p>{$assistantT("help.intro.cors")}</p>

            <div class="tabs" role="tablist" aria-label={$assistantT("help.title")}>
                {#each MODES as id, index (id)}
                    <button
                        bind:this={tabs[index]}
                        type="button"
                        role="tab"
                        id="assistant-help-tab-{id}"
                        aria-controls="assistant-help-panel-{id}"
                        aria-selected={mode === id}
                        tabindex={mode === id ? 0 : -1}
                        class:active={mode === id}
                        onclick={() => (mode = id)}
                        onkeydown={(event) => onTabKey(event, index)}
                    >
                        <span class="tab-title">{$assistantT(`help.${id}.tab`)}</span>
                        <span class="tab-level">{$assistantT(`help.${id}.level`)}</span>
                    </button>
                {/each}
            </div>

            <div
                class="panel"
                role="tabpanel"
                id="assistant-help-panel-{mode}"
                aria-labelledby="assistant-help-tab-{mode}"
            >
                <p>{$assistantT(`help.${mode}.summary`)}</p>

                {#if mode === "local"}
                    <ol>
                        <li>{$assistantT("help.local.install")}</li>
                        <li>
                            {$assistantT("help.local.origins")}
                            <dl>
                                <dt>{$assistantT("help.os.windows")}</dt>
                                <dd><pre>{commands.ollamaWindows}</pre></dd>
                                <dt>{$assistantT("help.os.mac")}</dt>
                                <dd><pre>{commands.ollamaMac}</pre></dd>
                            </dl>
                            <p class="note">{$assistantT("help.local.windowsSettings")}</p>
                            <p class="note">{$assistantT("help.local.macRestart")}</p>
                        </li>
                        <li>{$assistantT("help.local.restart")}</li>
                        <li>
                            {$assistantT("help.local.connect")}
                            <pre>{commands.ollamaUrl}</pre>
                        </li>
                    </ol>
                    <p class="note">{$assistantT("help.local.expose")}</p>
                    <p class="note">{$assistantT("help.local.network")}</p>
                    {#if studioUsesHttps}
                        <p class="note">{$assistantT("help.local.networkHttps")}</p>
                    {/if}
                    <p class="note">{$assistantT("help.local.lmstudio")}</p>
                    <p class="note">{$assistantT("help.local.permission")}</p>
                {:else if mode === "cors"}
                    <ol>
                        <li>
                            {$assistantT("help.cors.headers")}
                            <pre>{commands.corsHeaders}</pre>
                        </li>
                        <li>{$assistantT("help.cors.preflight")}</li>
                        <li>{$assistantT("help.cors.connect")}</li>
                    </ol>
                    <p class="note">{$assistantT("help.cors.openrouter")}</p>
                {:else}
                    <ol>
                        <li>
                            {$assistantT("help.proxy.install")}
                            <dl>
                                <dt>{$assistantT("help.os.windows")}</dt>
                                <dd><pre>{commands.caddyWindows}</pre></dd>
                                <dt>{$assistantT("help.os.mac")}</dt>
                                <dd><pre>{commands.caddyMac}</pre></dd>
                            </dl>
                            <p class="note">{$assistantT("help.proxy.installOther")}</p>
                        </li>
                        <li>
                            <div class="field">
                                <Label for="assistant-help-server"
                                    >{$assistantT("help.proxy.server")}</Label
                                >
                                <Input
                                    id="assistant-help-server"
                                    type="text"
                                    autocomplete="off"
                                    spellcheck={false}
                                    placeholder={$assistantT("help.proxy.serverPlaceholder")}
                                    bind:value={server}
                                    oninput={() => (used = false)}
                                />
                                {#if server.trim() !== "" && !target}
                                    <p class="note bad">
                                        {$assistantT("help.proxy.serverInvalid")}
                                    </p>
                                {/if}
                            </div>
                        </li>
                        <li>
                            {$assistantT("help.proxy.file")}
                            <div class="row">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={!target}
                                    onclick={downloadFile}
                                >
                                    {$assistantT("help.proxy.download")}
                                </Button>
                            </div>
                            <details>
                                <summary>{$assistantT("help.proxy.showFile")}</summary>
                                <pre>{fileText}</pre>
                            </details>
                        </li>
                        <li>
                            {$assistantT("help.proxy.start")}
                            <pre>{commands.caddyRun}</pre>
                        </li>
                        <li>
                            {$assistantT("help.proxy.connect")}
                            <pre>{target?.baseUrl ?? `http://localhost:${PROXY_PORT}/v1`}</pre>
                            {#if target}
                                <div class="row">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={used}
                                        onclick={useProxy}
                                    >
                                        {$assistantT("help.proxy.use")}
                                    </Button>
                                    {#if used}
                                        <span class="note" role="status"
                                            >{$assistantT("help.proxy.used")}</span
                                        >
                                    {/if}
                                </div>
                            {/if}
                        </li>
                        <li>{$assistantT("help.proxy.token")}</li>
                    </ol>
                    <p class="note">{$assistantT("help.proxy.running")}</p>
                    <p class="note">{$assistantT("help.local.permission")}</p>
                {/if}
            </div>
        </div>
    </Dialog.Content>
</Dialog.Root>

<style lang="scss">
    :global(.connection-help) {
        max-width: min(48rem, 90vw);
    }

    .help {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        font-size: var(--font-size-md);

        p {
            margin: 0;
        }
    }

    .tabs {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 0.25rem;
        padding: 0.25rem;
        border-radius: 0.5rem;
        background: var(--muted);

        button {
            display: flex;
            flex-direction: column;
            align-items: flex-start;
            gap: 0.125rem;
            padding: 0.375rem 0.625rem;
            border-radius: 0.375rem;
            text-align: left;
            color: var(--muted-foreground);
            cursor: pointer;

            &.active {
                background: var(--background);
                color: var(--foreground);
                box-shadow: 0 1px 2px rgb(0 0 0 / 0.1);
            }

            &:focus-visible {
                outline: 2px solid var(--primary);
                outline-offset: 1px;
            }
        }
    }

    .tab-title {
        font-weight: 600;
    }

    .tab-level {
        font-size: var(--font-size-sm);
    }

    .panel {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;

        ol {
            display: flex;
            flex-direction: column;
            gap: 0.5rem;
            margin: 0;
            padding-left: 1.25rem;
            list-style: decimal;
        }

        dl {
            display: grid;
            grid-template-columns: auto 1fr;
            gap: 0.25rem 0.75rem;
            align-items: center;
            margin: 0.375rem 0 0;
        }

        dt {
            font-size: var(--font-size-sm);
            color: var(--muted-foreground);
        }

        dd {
            margin: 0;
            min-width: 0;
        }

        pre {
            margin: 0.25rem 0 0;
            padding: 0.375rem 0.5rem;
            border-radius: 0.375rem;
            background: var(--muted);
            font-family: var(--font-family-mono);
            font-size: var(--font-size-sm);
            white-space: pre-wrap;
            word-break: break-all;
            user-select: all;
        }

        dd pre {
            margin: 0;
        }

        li > .note {
            margin-top: 0.375rem;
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
            margin-top: 0.375rem;
        }

        details {
            margin-top: 0.375rem;
        }

        summary {
            font-size: var(--font-size-sm);
            color: var(--muted-foreground);
            cursor: pointer;
        }
    }

    .note {
        font-size: var(--font-size-sm);
        color: var(--muted-foreground);

        &.bad {
            color: var(--destructive);
        }
    }
</style>
