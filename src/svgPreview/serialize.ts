import {
    UNKNOWN,
    DomNode,
    FRAGMENT,
    SVG_ICON,
    ElementValue,
    isPlainObject,
    IconComponent,
} from "../engine/values";
import {svgIconPaletteColor} from "./colors";

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/** React props that React renders as hyphenated SVG attributes. */
const HYPHENATED_MAP = new Map(
    [
        "accentHeight",
        "alignmentBaseline",
        "arabicForm",
        "baselineShift",
        "capHeight",
        "clipPath",
        "clipRule",
        "colorInterpolation",
        "colorInterpolationFilters",
        "colorProfile",
        "colorRendering",
        "dominantBaseline",
        "enableBackground",
        "fillOpacity",
        "fillRule",
        "floodColor",
        "floodOpacity",
        "fontFamily",
        "fontSize",
        "fontSizeAdjust",
        "fontStretch",
        "fontStyle",
        "fontVariant",
        "fontWeight",
        "glyphName",
        "glyphOrientationHorizontal",
        "glyphOrientationVertical",
        "horizAdvX",
        "horizOriginX",
        "imageRendering",
        "letterSpacing",
        "lightingColor",
        "markerEnd",
        "markerMid",
        "markerStart",
        "maskType",
        "overlinePosition",
        "overlineThickness",
        "paintOrder",
        "pointerEvents",
        "renderingIntent",
        "shapeRendering",
        "stopColor",
        "stopOpacity",
        "strikethroughPosition",
        "strikethroughThickness",
        "strokeDasharray",
        "strokeDashoffset",
        "strokeLinecap",
        "strokeLinejoin",
        "strokeMiterlimit",
        "strokeOpacity",
        "strokeWidth",
        "textAnchor",
        "textDecoration",
        "textRendering",
        "transformOrigin",
        "underlinePosition",
        "underlineThickness",
        "unicodeBidi",
        "unicodeRange",
        "unitsPerEm",
        "vectorEffect",
        "vertAdvY",
        "vertOriginX",
        "vertOriginY",
        "wordSpacing",
        "writingMode",
        "xHeight",
    ].map((name): [string, string] => [
        name,
        name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`),
    ]),
);

const RENAMED: Record<string, string> = {
    className: "class",
    htmlFor: "for",
    xlinkHref: "xlink:href",
    xlinkActuate: "xlink:actuate",
    xlinkArcrole: "xlink:arcrole",
    xlinkRole: "xlink:role",
    xlinkShow: "xlink:show",
    xlinkTitle: "xlink:title",
    xlinkType: "xlink:type",
    xmlBase: "xml:base",
    xmlLang: "xml:lang",
    xmlSpace: "xml:space",
    xmlnsXlink: "xmlns:xlink",
};

const IGNORED_PROPS = new Set([
    "key",
    "ref",
    "children",
    "sx",
    "dangerouslySetInnerHTML",
    "suppressHydrationWarning",
]);

/** Props consumed by MUI's SvgIcon that never reach the DOM as-is. */
const SVG_ICON_PROPS = new Set([
    "fontSize",
    "color",
    "htmlColor",
    "titleAccess",
    "inheritViewBox",
    "component",
    "classes",
    "className",
    "viewBox",
]);

const UNITLESS_CSS = new Set([
    "opacity",
    "fillOpacity",
    "strokeOpacity",
    "stopOpacity",
    "floodOpacity",
    "strokeWidth",
    "strokeMiterlimit",
    "zIndex",
    "flex",
    "flexGrow",
    "flexShrink",
    "fontWeight",
    "lineHeight",
    "order",
    "zoom",
]);

/** Containers whose content is not rendered directly. */
const NON_RENDERED = new Set([
    "defs",
    "clipPath",
    "mask",
    "symbol",
    "marker",
    "pattern",
    "linearGradient",
    "radialGradient",
    "filter",
    "title",
    "desc",
    "metadata",
    "style",
]);
const BLOCKED_TAGS = new Set(["script", "iframe", "object", "embed"]);
const VALID_NAME = /^[A-Za-z_][\w.:-]*$/;

export interface RenderResult {
    /** Standalone SVG markup (without the preview color). */
    svg: string;
    /** Root `color` (e.g. SvgIcon's `htmlColor`), used for `currentColor`. */
    color?: string;
    /** Number of attributes/children that could not be resolved and were omitted. */
    omitted: number;
    /** True when the icon has at least one drawable element. */
    drawable: boolean;
    /** False when every shape ends up with no fill and no stroke (renders nothing). */
    painted: boolean;
}

interface Paint {
    fill: string;
    stroke: string;
    hidden: boolean;
}

interface Ctx {
    omitted: number;
    drawable: boolean;
    /** True when at least one shape is painted (fill or stroke different from none). */
    painted: boolean;
    usesXlink: boolean;
    paint: Paint;
}

const DRAWABLE = new Set([
    "path",
    "circle",
    "rect",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "image",
    "use",
    "foreignObject",
]);

/** Renders an evaluated value (SvgIcon / svg element / DOM node / createSvgIcon result) as SVG markup. */
export function renderSvg(value: unknown): RenderResult | undefined {
    const ctx: Ctx = {
        omitted: 0,
        drawable: false,
        painted: false,
        usesXlink: false,
        paint: {fill: "black", stroke: "none", hidden: false},
    };
    const root = toRoot(value, ctx);
    if (!root) return undefined;
    const {attrs, children, color} = root;
    ctx.paint = nextPaint(ctx.paint, "svg", attrs);
    const body = children.map((child) => serializeChild(child, ctx)).join("");
    const attributes = new Map(attrs);
    attributes.delete("xmlns");
    if (color !== undefined) attributes.delete("color");
    if (!attributes.has("viewBox")) {
        const width = Number.parseFloat(attributes.get("width") ?? "");
        const height = Number.parseFloat(attributes.get("height") ?? "");
        attributes.set(
            "viewBox",
            Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
                ? `0 0 ${width} ${height}`
                : "0 0 24 24",
        );
    }
    const xlink =
        ctx.usesXlink || [...attributes.keys()].some((key) => key.startsWith("xlink:"));
    attributes.delete("xmlns:xlink");
    let open = `<svg xmlns="${SVG_NS}"`;
    if (xlink) open += ` xmlns:xlink="${XLINK_NS}"`;
    for (const [name, val] of attributes) open += ` ${name}="${escapeAttribute(val)}"`;
    return {
        svg: `${open}>${body}</svg>`,
        color,
        omitted: ctx.omitted,
        drawable: ctx.drawable,
        painted: ctx.painted,
    };
}

interface Root {
    attrs: Array<[string, string]>;
    children: unknown[];
    color?: string;
}

function toRoot(value: unknown, ctx: Ctx): Root | undefined {
    if (value instanceof IconComponent) return svgIconRoot({}, [value.element], ctx);
    if (value instanceof DomNode) {
        if (value.tag.toLowerCase() !== "svg") return undefined;
        const attrs = [...value.attrs];
        const style = styleToCss(value.style);
        if (style) attrs.push(["style", style]);
        const children: unknown[] =
            value.rawInner !== undefined
                ? [new RawMarkup(value.rawInner)]
                : value.children;
        const color = value.attrs.get("color");
        return {attrs, children, color};
    }
    if (value instanceof ElementValue) {
        if (value.tag === SVG_ICON) return svgIconRoot(value.props, value.children, ctx);
        if (value.tag === "svg") {
            const attrs = convertProps(value.props, ctx);
            const color = attrs.find(([name]) => name === "color")?.[1];
            return {attrs, children: value.children, color};
        }
        if (value.tag === FRAGMENT || value.tag === UNKNOWN) {
            const nested = findFirstRoot(value.children);
            return nested ? toRoot(nested, ctx) : undefined;
        }
        return undefined;
    }
    if (Array.isArray(value)) {
        const nested = findFirstRoot(value);
        return nested ? toRoot(nested, ctx) : undefined;
    }
    return undefined;
}

function findFirstRoot(values: unknown[]): unknown {
    for (const value of values) {
        if (
            value instanceof ElementValue &&
            (value.tag === SVG_ICON || value.tag === "svg")
        )
            return value;
        if (value instanceof DomNode && value.tag.toLowerCase() === "svg") return value;
        if (
            value instanceof ElementValue &&
            (value.tag === FRAGMENT || value.tag === UNKNOWN)
        ) {
            const nested = findFirstRoot(value.children);
            if (nested) return nested;
        }
        if (Array.isArray(value)) {
            const nested = findFirstRoot(value);
            if (nested) return nested;
        }
    }
    return undefined;
}

/** Mirrors MUI's SvgIcon: an `<svg>` child is merged into the root; otherwise fill is currentColor. */
function svgIconRoot(
    props: Record<string, unknown>,
    children: unknown[],
    ctx: Ctx,
): Root {
    const meaningful = flatten(children).filter(
        (child) => !(typeof child === "string" && !child.trim()),
    );
    const svgChild =
        meaningful.length === 1 &&
        meaningful[0] instanceof ElementValue &&
        meaningful[0].tag === "svg"
            ? (meaningful[0] as ElementValue)
            : undefined;

    const merged = new Map<string, string>();
    if (!props.inheritViewBox) {
        merged.set(
            "viewBox",
            typeof props.viewBox === "string" ? props.viewBox : "0 0 24 24",
        );
    }
    if (!svgChild) merged.set("fill", "currentColor");
    const ownProps = Object.fromEntries(
        Object.entries(props).filter(([key]) => !SVG_ICON_PROPS.has(key)),
    );
    for (const [name, value] of convertProps(ownProps, ctx)) merged.set(name, value);
    if (typeof props.titleAccess === "string") {
        children = [new ElementValue("title", {}, [props.titleAccess]), ...children];
    }
    if (svgChild) {
        for (const [name, value] of convertProps(svgChild.props, ctx))
            merged.set(name, value);
        children = svgChild.children;
    }
    // The `color` prop is applied through CSS by MUI, so it wins over `htmlColor`.
    const color =
        svgIconPaletteColor(props.color) ??
        (typeof props.htmlColor === "string" ? props.htmlColor : merged.get("color"));
    return {attrs: [...merged], children, color};
}

class RawMarkup {
    constructor(public markup: string) {}
}

function serializeChild(value: unknown, ctx: Ctx): string {
    if (value === null || value === undefined || value === false || value === true)
        return "";
    if (value === UNKNOWN) {
        ctx.omitted++;
        return "";
    }
    if (typeof value === "string" || typeof value === "number")
        return escapeText(String(value));
    if (Array.isArray(value))
        return value.map((child) => serializeChild(child, ctx)).join("");
    if (value instanceof RawMarkup) {
        ctx.drawable = true;
        ctx.painted = true;
        return stripScripts(value.markup);
    }
    if (value instanceof IconComponent)
        return serializeNestedSvg(svgIconRoot({}, [value.element], ctx), ctx);
    if (value instanceof DomNode) return serializeDom(value, ctx);
    if (value instanceof ElementValue) {
        if (value.tag === FRAGMENT || value.tag === UNKNOWN) {
            return value.children.map((child) => serializeChild(child, ctx)).join("");
        }
        if (value.tag === SVG_ICON)
            return serializeNestedSvg(svgIconRoot(value.props, value.children, ctx), ctx);
        const tag = value.tag;
        if (!VALID_NAME.test(tag) || BLOCKED_TAGS.has(tag.toLowerCase())) return "";
        const attrs = convertProps(value.props, ctx);
        const html = value.props.dangerouslySetInnerHTML;
        const inner = withPaint(ctx, tag, attrs, () =>
            isPlainObject(html) && typeof html.__html === "string"
                ? stripScripts(html.__html)
                : value.children.map((child) => serializeChild(child, ctx)).join(""),
        );
        return element(tag, attrs, inner, ctx);
    }
    return "";
}

function serializeNestedSvg(root: Root, ctx: Ctx): string {
    const inner = withPaint(ctx, "svg", root.attrs, () =>
        root.children.map((child) => serializeChild(child, ctx)).join(""),
    );
    return element("svg", root.attrs, inner, ctx);
}

function serializeDom(node: DomNode, ctx: Ctx): string {
    if (!VALID_NAME.test(node.tag) || BLOCKED_TAGS.has(node.tag.toLowerCase())) return "";
    const attrs = [...node.attrs];
    const style = styleToCss(node.style);
    if (style) attrs.push(["style", style]);
    const inner = withPaint(ctx, node.tag, attrs, () =>
        node.rawInner !== undefined
            ? stripScripts(node.rawInner)
            : node.children
                  .map((child) =>
                      typeof child === "string"
                          ? escapeText(child)
                          : serializeDom(child, ctx),
                  )
                  .join(""),
    );
    return element(node.tag, attrs, inner, ctx);
}

/** Tracks inherited fill/stroke while serializing `render`, flagging painted shapes. */
function withPaint(
    ctx: Ctx,
    tag: string,
    attrs: Array<[string, string]>,
    render: () => string,
): string {
    const previous = ctx.paint;
    ctx.paint = nextPaint(previous, tag, attrs);
    if (DRAWABLE.has(tag)) {
        ctx.drawable = true;
        const {fill, stroke, hidden} = ctx.paint;
        const alwaysPainted = tag === "image" || tag === "use" || tag === "foreignObject";
        if (!hidden && (alwaysPainted || !isNone(fill) || !isNone(stroke)))
            ctx.painted = true;
    }
    try {
        return render();
    } finally {
        ctx.paint = previous;
    }
}

function nextPaint(paint: Paint, tag: string, attrs: Array<[string, string]>): Paint {
    const values = new Map(attrs);
    const style = parseCss(values.get("style") ?? "");
    const read = (name: string) => style.get(name) ?? values.get(name);
    return {
        fill: read("fill") ?? paint.fill,
        stroke: read("stroke") ?? paint.stroke,
        hidden:
            paint.hidden ||
            NON_RENDERED.has(tag) ||
            read("display") === "none" ||
            read("visibility") === "hidden",
    };
}

function parseCss(css: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const declaration of css.split(";")) {
        const index = declaration.indexOf(":");
        if (index > 0)
            out.set(
                declaration.slice(0, index).trim(),
                declaration.slice(index + 1).trim(),
            );
    }
    return out;
}

function isNone(paint: string): boolean {
    const value = paint.trim().toLowerCase();
    return value === "none" || value === "transparent";
}

function element(
    tag: string,
    attrs: Array<[string, string]>,
    inner: string,
    ctx: Ctx,
): string {
    let open = `<${tag}`;
    for (const [name, value] of attrs) {
        if (name.startsWith("xlink:")) ctx.usesXlink = true;
        open += ` ${name}="${escapeAttribute(value)}"`;
    }
    return inner ? `${open}>${inner}</${tag}>` : `${open}/>`;
}

function convertProps(props: Record<string, unknown>, ctx: Ctx): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(props)) {
        if (IGNORED_PROPS.has(name) || /^on[A-Z]/.test(name)) continue;
        if (
            value === undefined ||
            value === null ||
            (value === false && name !== "focusable")
        )
            continue;
        if (value === UNKNOWN) {
            ctx.omitted++;
            continue;
        }
        const attribute = attributeName(name);
        if (!attribute) continue;
        if (name === "style") {
            const css = isPlainObject(value)
                ? styleToCss(value)
                : typeof value === "string"
                  ? value
                  : "";
            if (css) out.push(["style", css]);
            continue;
        }
        if (
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
        ) {
            out.push([attribute, String(value)]);
        }
    }
    return out;
}

function attributeName(name: string): string | undefined {
    const renamed = RENAMED[name] ?? HYPHENATED_MAP.get(name) ?? name;
    return VALID_NAME.test(renamed) ? renamed : undefined;
}

export function styleToCss(style: Record<string, unknown>): string {
    const parts: string[] = [];
    for (const [key, value] of Object.entries(style)) {
        if (typeof value !== "string" && typeof value !== "number") continue;
        const property = key.startsWith("--")
            ? key
            : key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
        const css =
            typeof value === "number" && value !== 0 && !UNITLESS_CSS.has(key)
                ? `${value}px`
                : String(value);
        parts.push(`${property}:${css}`);
    }
    return parts.join(";");
}

function flatten(values: unknown[]): unknown[] {
    const out: unknown[] = [];
    for (const value of values) {
        if (Array.isArray(value)) out.push(...flatten(value));
        else if (value instanceof ElementValue && value.tag === FRAGMENT)
            out.push(...flatten(value.children));
        else if (
            value !== null &&
            value !== undefined &&
            value !== false &&
            value !== true
        )
            out.push(value);
    }
    return out;
}

function stripScripts(markup: string): string {
    return markup
        .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "");
}

export function escapeAttribute(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function escapeText(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Light sanitization for raw `.svg` files. */
export function sanitizeSvgFile(markup: string): string {
    return stripScripts(
        markup.replace(/<\?xml[\s\S]*?\?>/, "").replace(/<!DOCTYPE[\s\S]*?>/i, ""),
    ).trim();
}
