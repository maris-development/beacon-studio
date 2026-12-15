import { describe, expect, it } from "vitest";
import { sanitizeHtml } from "../sanitize-html";

describe("sanitizeHtml", () => {
    it("opens a link in a new tab", () => {
        const html = sanitizeHtml('<a href="https://x.test">x</a>');
        const box = document.createElement("div");
        box.innerHTML = html;
        const link = box.querySelector("a");
        expect(link?.getAttribute("target")).toBe("_blank");
        expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
    });

    it("takes other allowed tags", () => {
        const html = "<h1>t</h1><em>e</em><b>b</b>";
        expect(sanitizeHtml(html, { allowedTags: ["h1", "em"] })).toBe("<h1>t</h1><em>e</em>b");
    });

    it("takes other allowed attributes", () => {
        const html = '<a href="https://x.test" title="t" class="c">x</a>';
        const out = sanitizeHtml(html, { allowedAttr: ["href"] });
        expect(out).toContain("href=");
        expect(out).not.toContain("title=");
        expect(out).not.toContain("class=");
    });
});
