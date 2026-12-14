import {
    ElementValue,
    FRAGMENT,
    Placeholder,
    UNKNOWN,
    isPrimitive,
} from "../engine/values";

const BLOCK_TAGS = new Set([
    "div",
    "p",
    "li",
    "ul",
    "ol",
    "section",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
]);
const BOLD_TAGS = new Set(["strong", "b"]);
const ITALIC_TAGS = new Set(["em", "i"]);
const MARKUP_TAG = /<\/?([a-z][a-z0-9]*)\s*\/?>/gi;

interface Segment {
    text: string;
    bold?: boolean;
    italic?: boolean;
    code?: boolean;
    sup?: boolean;
    sub?: boolean;
}

/** Flattens a translation result (string with markup, JSX tree, array...) into styled segments. */
function segments(value: unknown, style: Omit<Segment, "text"> = {}): Segment[] {
    if (
        value === null ||
        value === undefined ||
        value === false ||
        value === true ||
        value === UNKNOWN
    )
        return [];
    if (Array.isArray(value)) return value.flatMap((item) => segments(item, style));
    if (value instanceof Placeholder) return [{...style, text: value.toString()}];
    if (isPrimitive(value)) return markupSegments(String(value), style);
    if (value instanceof ElementValue) {
        const tag =
            typeof value.tag === "string"
                ? value.tag.toLowerCase()
                : value.tag === FRAGMENT
                  ? ""
                  : "?";
        if (tag === "br") return [{text: "\n"}];
        const next = {
            ...style,
            bold: style.bold || BOLD_TAGS.has(tag),
            italic: style.italic || ITALIC_TAGS.has(tag),
            code: style.code || tag === "code",
            sup: style.sup || tag === "sup",
            sub: style.sub || tag === "sub",
        };
        const inner = value.children.flatMap((child) => segments(child, next));
        if (BLOCK_TAGS.has(tag))
            return [
                {text: "\n"},
                ...(tag === "li" ? [{text: "• "}] : []),
                ...inner,
                {text: "\n"},
            ];
        return inner;
    }
    return [];
}

/** Parses the inline markup supported by the `Translate` component (`<strong>`, `<br/>`...). */
function markupSegments(text: string, style: Omit<Segment, "text">): Segment[] {
    if (!text.includes("<")) return [{...style, text}];
    const out: Segment[] = [];
    const stack: string[] = [];
    let cursor = 0;
    const current = () => ({
        ...style,
        bold: style.bold || stack.some((tag) => BOLD_TAGS.has(tag)),
        italic: style.italic || stack.some((tag) => ITALIC_TAGS.has(tag)),
        sup: style.sup || stack.includes("sup"),
        sub: style.sub || stack.includes("sub"),
    });
    for (const match of text.matchAll(MARKUP_TAG)) {
        const [raw, rawTag] = match;
        const tag = rawTag.toLowerCase();
        if ((match.index ?? 0) > cursor)
            out.push({...current(), text: text.slice(cursor, match.index)});
        cursor = (match.index ?? 0) + raw.length;
        if (tag === "br") out.push({text: "\n"});
        else if (raw.startsWith("</")) {
            const index = stack.lastIndexOf(tag);
            if (index !== -1) stack.splice(index, 1);
            if (BLOCK_TAGS.has(tag)) out.push({text: "\n"});
        } else if (!raw.endsWith("/>")) {
            if (BLOCK_TAGS.has(tag)) out.push({text: "\n"});
            stack.push(tag);
        }
    }
    if (cursor < text.length) out.push({...current(), text: text.slice(cursor)});
    return out;
}

function tidy(text: string): string {
    return text
        .replace(/[ \t]*\n[ \t]*/g, "\n")
        .replace(/\n{2,}/g, "\n")
        .replace(/^\n+|\n+$/g, "");
}

export function toPlainText(value: unknown): string {
    return tidy(
        segments(value)
            .map((segment) => segment.text)
            .join(""),
    );
}

/** Markdown for hovers; `placeholders` (`{entity}`) are highlighted as code. */
/** Joins consecutive segments sharing the same style (`{percent}%` -> one bold run). */
function mergeSegments(items: Segment[]): Segment[] {
    const out: Segment[] = [];
    const style = (segment: Segment) =>
        `${segment.bold}|${segment.italic}|${segment.code}|${segment.sup}|${segment.sub}`;
    for (const segment of items) {
        const last = out[out.length - 1];
        if (
            last &&
            segment.text !== "\n" &&
            last.text !== "\n" &&
            style(last) === style(segment)
        ) {
            last.text += segment.text;
        } else {
            out.push({...segment});
        }
    }
    return out;
}

export function toMarkdown(value: unknown, placeholders: string[] = []): string {
    const parts = mergeSegments(segments(value)).map((segment) => {
        if (segment.text === "\n") return "\n";
        let text = escapeMarkdown(segment.text);
        if (!text.trim()) return text;
        const leading = /^\s*/.exec(text)?.[0] ?? "";
        const trailing = /\s*$/.exec(text)?.[0] ?? "";
        text = text.trim();
        if (segment.code) text = `\`${segment.text.trim()}\``;
        if (segment.bold) text = `**${text}**`;
        if (segment.italic) text = `*${text}*`;
        if (segment.sup) text = `<sup>${text}</sup>`;
        if (segment.sub) text = `<sub>${text}</sub>`;
        return leading + text + trailing;
    });
    let markdown = tidy(parts.join("")).replace(/\n/g, "  \n");
    for (const name of new Set(placeholders)) {
        // `{name}` and member paths such as `{options.width}`, possibly upper-cased by transforms.
        const markdownName = escapeRegExp(escapeMarkdown(name));
        const pattern = new RegExp(
            String.raw`\\\{${markdownName}(?:\.(?:\\_|\w)+)*\\\}`,
            "gi",
        );
        markdown = markdown.replace(
            pattern,
            (match) => `\`${match.replace(/\\/g, "")}\``,
        );
    }
    return markdown;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeMarkdown(text: string): string {
    return text.replace(/[\\`*_{}[\]()#+\-!|<>~]/g, "\\$&");
}

/** Single-line, truncated text for inline decorations. */
export function inlineText(text: string, maxLength: number): string {
    const flat = text
        .replace(/\s*\n\s*/g, " ⏎ ")
        .replace(/\s+/g, " ")
        .trim();
    if (flat.length <= maxLength) return flat;
    return `${flat.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}
