import { registerModuleCatalog, type CatalogKey } from "@/i18n";
import en from "./locales/en.json";
import es from "./locales/es.json";
import it from "./locales/it.json";
import nl from "./locales/nl.json";

export type AssistantMessageKey = CatalogKey<typeof en>;

const assistantI18n = registerModuleCatalog("assistant", { en, es, it, nl });

export const assistantT = assistantI18n.t;
export const assistantTranslate = assistantI18n.translate;
