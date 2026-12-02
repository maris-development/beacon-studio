import DOMPurify from "dompurify";
import { Marked } from "marked";

const ALLOWED_TAGS = [
    "a",
    "blockquote",
    "br",
    "code",
    "del",
    "em",
    "hr",
    "li",
    "ol",
    "p",
    "pre",
    "strong",
    "table",
    "tbody",
    "td",
    "th",
    "thead",
    "tr",
    "ul"
];

const ALLOWED_ATTR = ["href", "title", "align"];

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

const marked = new Marked({ gfm: true, breaks: true });

marked.use({
    renderer: {
        // Model text can hold HTML from a tool result, so it shows as text.
        html({ text }) {
            return escapeHtml(text);
        },
        // An image URL can carry data out of the page, so only the alt text shows.
        image({ text }) {
            return escapeHtml(text);
        },
        heading({ tokens }) {
            return `<p><strong>${this.parser.parseInline(tokens)}</strong></p>\n`;
        }
    }
});

/** Model Markdown as safe HTML for a chat bubble. */
export function renderMarkdown(text: string): string {
    if (text === "") {
        return "";
    }
    if (!DOMPurify.isSupported) {
        return escapeHtml(text);
    }
    const html = marked.parse(text, { async: false });
    const body = DOMPurify.sanitize(html, {
        ALLOWED_TAGS,
        ALLOWED_ATTR,
        RETURN_DOM: true
    }) as HTMLElement;
    for (const anchor of body.querySelectorAll("a")) {
        anchor.setAttribute("target", "_blank");
        anchor.setAttribute("rel", "noopener noreferrer");
    }
    return body.innerHTML;
}
