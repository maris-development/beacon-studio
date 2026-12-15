<script lang="ts">
    import { onMount } from "svelte";
    import Button from "@/components/buttons/Button.svelte";
    import { Checkbox } from "@/components/ui/checkbox";
    import { Input } from "@/components/ui/input";
    import { Label } from "@/components/ui/label";
    import { originOf } from "@/utils";
    import { assistantT } from "../i18n";
    import { assistantConfig } from "../state/provider-config";
    import {
        clearToken,
        getToken,
        isRemembered,
        restoreToken,
        savedTokenOrigin,
        setToken
    } from "../state/token-vault";

    let tokenInput = $state("");
    let remember = $state(false);
    let tokenFailed = $state(false);

    const config = $derived($assistantConfig);

    // Null unless the base URL is a valid http or https URL.
    const origin = $derived(originOf(config.baseUrl));

    const tokenSaved = $derived(origin !== null && $savedTokenOrigin === origin);

    onMount(() => {
        void (async () => {
            await restoreToken();
            remember = await isRemembered();
        })();
    });

    async function saveToken() {
        tokenFailed = false;
        try {
            await setToken(config.baseUrl, tokenInput, remember);
            tokenInput = "";
        } catch {
            tokenFailed = true;
        }
    }

    async function removeToken() {
        tokenFailed = false;
        await clearToken();
        tokenInput = "";
    }

    async function onRemember(value: boolean) {
        remember = value;
        const saved = getToken(config.baseUrl);
        if (saved === null) {
            // A vault entry of another origin must not return after a reload.
            if (!value) {
                await clearToken();
            }
            return;
        }
        tokenFailed = false;
        try {
            await setToken(config.baseUrl, saved, value);
        } catch {
            tokenFailed = true;
        }
    }
</script>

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
</style>
