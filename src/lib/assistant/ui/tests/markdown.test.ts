import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../markdown";

function dom(markdown: string): HTMLElement {
    const box = document.createElement("div");
    box.innerHTML = renderMarkdown(markdown);
    return box;
}

describe("renderMarkdown", () => {
    it("renders bold, inline code and lists", () => {
        const box = dom("**Tables**\n\n- `prj_a`\n- `prj_b`");
        expect(box.querySelector("strong")?.textContent).toBe("Tables");
        expect([...box.querySelectorAll("li code")].map((code) => code.textContent)).toEqual([
            "prj_a",
            "prj_b"
        ]);
    });

    it("renders a table", () => {
        const box = dom("| a | b |\n|---|---|\n| 1 | 2 |");
        expect(box.querySelectorAll("table td").length).toBe(2);
    });

    it("renders a heading as a strong paragraph", () => {
        const box = dom("## Columns");
        expect(box.querySelector("h2")).toBeNull();
        expect(box.querySelector("p strong")?.textContent).toBe("Columns");
    });

    it("shows raw HTML as text", () => {
        const box = dom('<img src="x" onerror="alert(1)"> and <b>bold</b>');
        expect(box.querySelector("img")).toBeNull();
        expect(box.querySelector("b")).toBeNull();
        expect(box.textContent).toContain('<img src="x" onerror="alert(1)">');
    });

    it("loads no image", () => {
        const box = dom("![data](https://evil.test/?d=secret)");
        expect(box.querySelector("img")).toBeNull();
    });

    it("opens a link in a new tab and drops a script link", () => {
        const box = dom("[docs](https://beacon.test/docs) [bad](javascript:alert(1))");
        const links = [...box.querySelectorAll("a")];
        const good = links.find((link) => link.textContent === "docs");
        expect(good?.getAttribute("target")).toBe("_blank");
        expect(good?.getAttribute("rel")).toBe("noopener noreferrer");
        const bad = links.find((link) => link.textContent === "bad");
        expect(bad?.getAttribute("href") ?? null).toBeNull();
    });

    it("gives an empty string for empty text", () => {
        expect(renderMarkdown("")).toBe("");
    });
});
