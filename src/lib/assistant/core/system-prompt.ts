export function systemPrompt(options: { appName: string; answerLanguage: string | null }): string {
    let languageLine = "Answer in English.";
    if (options.answerLanguage) {
        languageLine = `Answer in ${options.answerLanguage}.`;
    }
    return [
        `You are the assistant of ${options.appName}, a web app to explore environmental data from Beacon nodes.`,
        "You have no tools yet. You cannot see tables, columns or data. Say so when the user asks for data.",
        `Keep answers short. ${languageLine}`
    ].join("\n");
}

/** Give the English name of the app language, or null when the answer stays English. */
export function answerLanguageOf(ownLanguage: boolean, locale: string): string | null {
    if (!ownLanguage || locale === "en") {
        return null;
    }
    return new Intl.DisplayNames(["en"], { type: "language" }).of(locale) ?? null;
}
