import {UNKNOWN, Builtin} from "../engine/values";

interface Color {
    type: "rgb" | "hsl";
    values: [number, number, number];
    alpha?: number;
}

function decompose(color: string): Color | undefined {
    const value = color.trim();
    if (value.startsWith("#")) {
        let hex = value.slice(1);
        if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return undefined;
        if (hex.length <= 4) hex = [...hex].map((char) => char + char).join("");
        const channels =
            hex.match(/.{2}/g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
        return {
            type: "rgb",
            values: [channels[0], channels[1], channels[2]],
            alpha:
                channels.length === 4
                    ? Number((channels[3] / 255).toFixed(3))
                    : undefined,
        };
    }
    const match = /^(rgb|hsl)a?\(([^)]*)\)$/i.exec(value);
    if (!match) return undefined;
    const parts = match[2]
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map((part) => Number.parseFloat(part));
    if (parts.length < 3 || parts.some((part) => Number.isNaN(part))) return undefined;
    return {
        type: match[1].toLowerCase() as "rgb" | "hsl",
        values: [parts[0], parts[1], parts[2]],
        alpha: parts[3],
    };
}

function recompose(color: Color): string {
    const [a, b, c] = color.values;
    const channels = color.type === "hsl" ? `${a}, ${b}%, ${c}%` : `${a}, ${b}, ${c}`;
    return color.alpha === undefined
        ? `${color.type}(${channels})`
        : `${color.type}a(${channels}, ${color.alpha})`;
}

function clamp(value: number, min = 0, max = 1): number {
    return Math.min(Math.max(min, value), max);
}

function alpha(color: string, value: number): string | undefined {
    const parsed = decompose(color);
    if (!parsed) return undefined;
    return recompose({...parsed, alpha: clamp(value)});
}

function shift(color: string, coefficient: number, lighten: boolean): string | undefined {
    const parsed = decompose(color);
    if (!parsed) return undefined;
    const amount = clamp(coefficient);
    const values = parsed.values.map((channel, index) => {
        if (parsed.type === "hsl") {
            if (index !== 2) return channel;
            return lighten ? channel + (100 - channel) * amount : channel * (1 - amount);
        }
        return Math.round(
            lighten ? channel + (255 - channel) * amount : channel * (1 - amount),
        );
    }) as [number, number, number];
    return recompose({...parsed, values});
}

/** `alpha`, `darken`, `lighten` from `@mui/material/styles` / `@mui/system`. */
export function muiColorHelpers(): Record<string, Builtin> {
    const wrap = (
        name: string,
        fn: (color: string, value: number) => string | undefined,
    ) =>
        new Builtin(name, ([color, value]) =>
            typeof color === "string" && typeof value === "number"
                ? (fn(color, value) ?? UNKNOWN)
                : UNKNOWN,
        );
    return {
        alpha: wrap("alpha", alpha),
        darken: wrap("darken", (color, value) => shift(color, value, false)),
        lighten: wrap("lighten", (color, value) => shift(color, value, true)),
    };
}
