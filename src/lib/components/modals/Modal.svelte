<script lang="ts">
    import { Utils } from "@/utils";
    import { onMount } from "svelte";
    import { t } from "@/i18n";

    /** Parent passes these in to handle save/close; optionally a record for editing */
    export let onClose: () => void;
    export let canCloseModal: boolean = true;
    export let title: string = "";
    export let width: string = "500px";
    export let subtitle: string = "";
    /** "clear" keeps the page behind the modal visible, for a setting that shows its effect live. */
    export let backdrop: "dim" | "clear" = "dim";

    let shortRandomString = Utils.randomUUID().slice(0, 8);

    function closeModalOnEscape(event: KeyboardEvent) {
        // The test reads the value of now. A caller can block the close while a
        // task runs, and release it after.
        if (event.key === "Escape" && canCloseModal) {
            onClose();
        }
    }

    onMount(() => {
        document.addEventListener("keydown", closeModalOnEscape);

        return () => {
            document.removeEventListener("keydown", closeModalOnEscape);
        };
    });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
    id="modal-backdrop-{shortRandomString}"
    class="backdrop"
    class:clear={backdrop === "clear"}
    role="presentation"
    on:click={() => (canCloseModal ? onClose() : undefined)}
>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
        id="modal-{shortRandomString}"
        class="modal"
        role="dialog"
        tabindex="-1"
        aria-modal="true"
        aria-labelledby="modal-title-{shortRandomString}"
        style="--width: {width};"
        on:click|stopPropagation
    >
        <header id="modal-title-{shortRandomString}">
            <h2>{title}</h2>
            {#if subtitle}
                <p class="subtitle">{subtitle}</p>
            {/if}
            {#if canCloseModal}
                <button class="close-button" on:click={onClose} aria-label={$t("modal.close")}>
                    &times;
                </button>
            {/if}
        </header>
        <div id="modal-content-{shortRandomString}" class="modal-content">
            <slot />
        </div>
        <footer>
            <slot name="footer" />
        </footer>
    </div>
</div>

<style lang="scss">
    .backdrop {
        position: fixed;
        inset: 0;
        background: var(--overlay);
        cursor: default;
        z-index: 49;

        // Without the dim, a stronger shadow lifts the box off the page.
        &.clear {
            background: transparent;

            .modal {
                box-shadow: 0 4px 24px rgba(0, 0, 0, 0.3);
            }
        }

        .modal {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: var(--card);
            padding: 1rem;
            border-radius: 0.5rem;
            // A modal never takes more than 90% of the window, in both directions.
            // The header and the footer keep their place, and the content scrolls.
            display: flex;
            flex-direction: column;
            width: 90%;
            max-width: min(var(--width, 400px), 90vw);
            max-height: 90vh;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.1);

            .modal-content {
                min-height: 0;
                overflow-y: auto;
            }

            header {
                font-size: var(--font-size-xl);
                margin-bottom: 1rem;

                .subtitle {
                    margin: 0.25rem 0 0;
                    font-size: var(--font-size-sm);
                    color: var(--muted-foreground);
                    word-break: break-all;
                }

                .close-button {
                    background: none;
                    border: none;
                    font-size: var(--font-size-icon);
                    cursor: pointer;
                    color: var(--foreground);
                    position: absolute;
                    top: 0.5rem;
                    right: 0.5rem;
                    width: 1rem;
                    height: 1rem;
                    line-height: 1rem;
                    vertical-align: middle;

                    &:hover {
                        color: var(--foreground);
                    }
                }
            }

            footer {
                margin-top: 1rem;
                text-align: right;
            }
        }
    }
</style>
