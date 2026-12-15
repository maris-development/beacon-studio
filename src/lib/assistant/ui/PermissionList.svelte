<script lang="ts">
    import { Checkbox } from "@/components/ui/checkbox";
    import { InfoTip } from "@/components/ui/info-tip";
    import { Label } from "@/components/ui/label";
    import { resolveLocale } from "@/i18n";
    import { settings } from "@/stores/settings";
    import { assistantT } from "../i18n";
    import {
        assistantConfig,
        DEFAULT_PERMISSIONS,
        updateConfig,
        type AssistantPermissions
    } from "../state/provider-config";

    const PERMISSIONS = Object.keys(DEFAULT_PERMISSIONS) as (keyof AssistantPermissions)[];

    const config = $derived($assistantConfig);

    const uiLocale = $derived(resolveLocale($settings.language));

    const languageName = $derived.by(() => {
        try {
            return new Intl.DisplayNames([uiLocale], { type: "language" }).of(uiLocale) ?? uiLocale;
        } catch {
            return uiLocale;
        }
    });

    function setPermission(key: keyof AssistantPermissions, value: boolean) {
        updateConfig({ permissions: { ...config.permissions, [key]: value } });
    }
</script>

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

<style lang="scss">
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
    }
</style>
