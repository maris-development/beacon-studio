import { registerModuleCatalog, type CatalogKey } from "@/i18n";
import type { DeepPartial } from "@/brand/define";
import en from "./locales/en.json";
import es from "./locales/es.json";
import it from "./locales/it.json";
import nl from "./locales/nl.json";

export type AssistantMessageKey = CatalogKey<typeof en>;

const assistantI18n = registerModuleCatalog("assistant", {
    en,
    es: es satisfies DeepPartial<typeof en>,
    it: it satisfies DeepPartial<typeof en>,
    nl: nl satisfies DeepPartial<typeof en>
});

export const assistantT = assistantI18n.t;
export const assistantTranslate = assistantI18n.translate;
