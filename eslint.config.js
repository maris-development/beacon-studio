import prettier from "eslint-config-prettier";
import { includeIgnoreFile } from "@eslint/compat";
import js from "@eslint/js";
import svelte from "eslint-plugin-svelte";
import globals from "globals";
import { fileURLToPath } from "node:url";
import ts from "typescript-eslint";
import svelteConfig from "./svelte.config.js";

const gitignorePath = fileURLToPath(new URL("./.gitignore", import.meta.url));

const TRANSLATE_HINT = "Put user-visible text in src/lib/i18n/locales/en.json and read it with $t.";

// User-visible text must come from the catalog, see AGENTS.md "Translations".
const NO_LITERAL_MARKUP_TEXT = [
    {
        selector:
            "SvelteText[value=/[A-Za-z]{2,}/]:not(SvelteStyleElement > SvelteText, SvelteScriptElement > SvelteText)",
        message: `Literal text in markup. ${TRANSLATE_HINT}`
    },
    {
        selector:
            "SvelteAttribute[key.name=/^(title|placeholder|aria-label|alt|label)$/] > SvelteLiteral[value=/[A-Za-z]{2,}/]",
        message: `Literal text in a user-visible attribute. ${TRANSLATE_HINT}`
    }
];

const NO_LITERAL_TOAST_TEXT = [
    {
        selector:
            "CallExpression[callee.name=/^(addToast|askConfirm|askAlert)$/] Property[key.name=/^(message|title|note|confirmLabel|cancelLabel)$/] > Literal[value=/[A-Za-z]{2,}/]",
        message: `Literal text in a toast or a question. Use a key. ${TRANSLATE_HINT}`
    },
    {
        selector:
            "CallExpression[callee.name=/^(addToast|askConfirm|askAlert)$/] Property[key.name=/^(message|title|note|confirmLabel|cancelLabel)$/] > TemplateLiteral:has(TemplateElement[value.raw=/[A-Za-z]{2,}/])",
        message: `Literal text in a toast or a question. Use a key. ${TRANSLATE_HINT}`
    }
];

export default ts.config(
    includeIgnoreFile(gitignorePath),
    js.configs.recommended,
    ...ts.configs.recommended,
    ...svelte.configs.recommended,
    prettier,
    ...svelte.configs.prettier,
    {
        languageOptions: {
            globals: { ...globals.browser, ...globals.node }
        },
        rules: {
            "no-undef": "off",
            "svelte/no-navigation-without-resolve": "off"
        }
    },
    {
        files: ["**/*.svelte", "**/*.svelte.ts", "**/*.svelte.js"],
        languageOptions: {
            parserOptions: {
                projectService: true,
                extraFileExtensions: [".svelte"],
                parser: ts.parser,
                svelteConfig
            }
        }
    },
    // Layer rule, see AGENTS.md. Imports point one way only:
    // beacon-api -> query / geo -> stores -> components -> routes.
    // Without this guard the rule decays: a type gets declared in a .svelte file,
    // and the domain layer reaches up into a component to import it.
    {
        // `beacon-api` is not listed. It imports `stores/toasts` and
        // `stores/query-store` today, so the rule would fail on existing code. Untangle
        // that separately, then add it here.
        files: ["src/lib/query/**", "src/lib/geo/**", "src/lib/access/**", "src/lib/stores/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/components/*", "**/components/*"],
                            message:
                                "Layer violation: this file sits below the component layer. Move the shared type or function into src/lib/query or src/lib/geo instead of importing a component."
                        }
                    ]
                }
            ]
        }
    },
    {
        files: ["src/**/*.svelte"],
        // A developer page with no link to it.
        ignores: ["src/routes/test/**"],
        rules: {
            "no-restricted-syntax": ["error", ...NO_LITERAL_MARKUP_TEXT, ...NO_LITERAL_TOAST_TEXT]
        }
    },
    {
        files: ["src/**/*.ts"],
        rules: {
            "no-restricted-syntax": ["error", ...NO_LITERAL_TOAST_TEXT]
        }
    },
    // The assistant stays apart from Studio, see spec section 5.11.
    // These two rules use the typescript-eslint variant, so the stores layer rule keeps its own.
    {
        files: ["src/**/*.{ts,svelte}"],
        ignores: ["src/lib/assistant/**", "src/routes/+layout.svelte", "src/brands/**"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "@/assistant",
                                "@/assistant/*",
                                "$lib/assistant",
                                "$lib/assistant/*",
                                "**/assistant",
                                "**/assistant/*"
                            ],
                            message:
                                "Boundary violation (spec section 5.11): only src/routes/+layout.svelte imports the assistant, and only its index."
                        }
                    ]
                }
            ]
        }
    },
    {
        files: ["src/routes/+layout.svelte"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/assistant/*", "$lib/assistant/*"],
                            message:
                                "Boundary violation (spec section 5.11): the layout imports only the index of the assistant."
                        }
                    ]
                }
            ]
        }
    },
    {
        files: ["src/lib/assistant/core/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "**/host/*",
                                "**/ui/*",
                                "**/state/*",
                                "@/services/*",
                                "@/stores/*",
                                "@/components/*",
                                "@/telemetry/*",
                                "$lib/services/*",
                                "$lib/stores/*",
                                "$lib/components/*",
                                "$lib/telemetry/*",
                                "**/host",
                                "**/ui",
                                "**/state",
                                "**/services/*",
                                "**/stores/*",
                                "**/components/*",
                                "**/telemetry/*"
                            ],
                            message:
                                "Boundary violation (spec section 5.11): assistant/core is pure. It imports no host, ui, state, service, store, component or telemetry."
                        }
                    ]
                }
            ]
        }
    },
    {
        files: ["src/lib/assistant/state/**", "src/lib/assistant/ui/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "@/services/*",
                                "@/telemetry/*",
                                "@/stores/*",
                                "!@/stores/settings",
                                "@/components/*",
                                "!@/components/ui",
                                "!@/components/ui/*",
                                "!@/components/buttons",
                                "@/components/buttons/*",
                                "!@/components/buttons/Button.svelte",
                                "$lib/services/*",
                                "$lib/telemetry/*",
                                "$lib/stores/*",
                                "!$lib/stores/settings",
                                "**/services/*",
                                "**/telemetry/*",
                                "**/stores/*",
                                "!**/stores/settings",
                                "$lib/components/*",
                                "!$lib/components/ui",
                                "!$lib/components/ui/*",
                                "!$lib/components/buttons",
                                "$lib/components/buttons/*",
                                "!$lib/components/buttons/Button.svelte"
                            ],
                            message:
                                "Boundary violation (spec section 5.11): assistant state and ui reach Studio only through stores/settings, components/ui and Button."
                        }
                    ]
                }
            ]
        }
    },
    {
        files: ["src/lib/assistant/**"],
        rules: {
            "no-console": "error"
        }
    },
    // The translation layer sits at the bottom. Every layer imports it, so it imports only the brand.
    {
        files: ["src/lib/i18n/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: [
                                "@/*",
                                "$lib/*",
                                "../*",
                                "!@/i18n",
                                "!@/i18n/*",
                                "!@/brand",
                                "!@/brand/*"
                            ],
                            message:
                                "Layer violation: src/lib/i18n imports only svelte-i18n, its catalogs and the brand. Every other layer imports it."
                        }
                    ]
                }
            ]
        }
    },
    // The brand is pure config below every layer, see AGENTS.md "Brands".
    {
        files: ["src/lib/brand/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["@/*", "$lib/*", "!$lib/assets"],
                            message:
                                "Layer violation: src/lib/brand imports only the brand folder and assets. Every other layer imports it."
                        }
                    ]
                }
            ]
        }
    },
    // A brand folder holds overrides only. A brand feature goes in shared code behind a BrandConfig field.
    {
        files: ["src/brands/**"],
        rules: {
            "@typescript-eslint/no-restricted-imports": [
                "error",
                {
                    paths: [
                        {
                            name: "@/brand",
                            message:
                                "@/brand imports $brand, so a brand that imports it makes a cycle. Import @/brand/define."
                        }
                    ],
                    patterns: [
                        {
                            group: ["$brand", "$brand/*"],
                            message:
                                "$brand is the active brand, not this one. Import a file of this brand with a relative path."
                        },
                        {
                            group: [
                                "@/*",
                                "$lib/*",
                                "!@/brand",
                                "@/brand/*",
                                "!@/brand/define",
                                "!@/i18n"
                            ],
                            message:
                                "A brand is config. It imports only @/brand/define, types of @/i18n and its own files."
                        },
                        {
                            group: ["@/i18n"],
                            allowTypeImports: true,
                            message: "A brand imports only types of @/i18n."
                        }
                    ]
                }
            ]
        }
    }
);
