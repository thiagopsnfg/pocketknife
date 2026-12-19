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

/** MUI's default light palette (`createTheme()`), used where the app theme is not available. */
export const MUI_DEFAULT_PALETTE = {
    mode: "light",
    common: {black: "#000", white: "#fff"},
    primary: {main: "#1976d2", light: "#42a5f5", dark: "#1565c0", contrastText: "#fff"},
    secondary: {main: "#9c27b0", light: "#ba68c8", dark: "#7b1fa2", contrastText: "#fff"},
    error: {main: "#d32f2f", light: "#ef5350", dark: "#c62828", contrastText: "#fff"},
    warning: {main: "#ed6c02", light: "#ff9800", dark: "#e65100", contrastText: "#fff"},
    info: {main: "#0288d1", light: "#03a9f4", dark: "#01579b", contrastText: "#fff"},
    success: {main: "#2e7d32", light: "#4caf50", dark: "#1b5e20", contrastText: "#fff"},
    grey: {
        50: "#fafafa",
        100: "#f5f5f5",
        200: "#eeeeee",
        300: "#e0e0e0",
        400: "#bdbdbd",
        500: "#9e9e9e",
        600: "#757575",
        700: "#616161",
        800: "#424242",
        900: "#212121",
    },
    text: {
        primary: "rgba(0, 0, 0, 0.87)",
        secondary: "rgba(0, 0, 0, 0.6)",
        disabled: "rgba(0, 0, 0, 0.38)",
    },
    divider: "rgba(0, 0, 0, 0.12)",
    background: {paper: "#fff", default: "#fff"},
    action: {
        active: "rgba(0, 0, 0, 0.54)",
        hover: "rgba(0, 0, 0, 0.04)",
        selected: "rgba(0, 0, 0, 0.08)",
        disabled: "rgba(0, 0, 0, 0.26)",
        disabledBackground: "rgba(0, 0, 0, 0.12)",
    },
} as const;

/** CSS color MUI's `SvgIcon` applies for its `color` prop (`primary`, `action`...). */
export function svgIconPaletteColor(color: unknown): string | undefined {
    if (typeof color !== "string") return undefined;
    if (color === "action") return MUI_DEFAULT_PALETTE.action.active;
    if (color === "disabled") return MUI_DEFAULT_PALETTE.action.disabled;
    const entry = (MUI_DEFAULT_PALETTE as Record<string, unknown>)[color];
    if (entry && typeof entry === "object" && "main" in entry)
        return (entry as {main: string}).main;
    return undefined;
}

/** A plain-object copy of MUI's default theme, returned by `useTheme()`. */
export function muiDefaultTheme(): Record<string, unknown> {
    const palette = JSON.parse(JSON.stringify(MUI_DEFAULT_PALETTE)) as Record<
        string,
        unknown
    >;
    return {
        palette,
        spacing: new Builtin("spacing", (args) =>
            args.length && args.every((value) => typeof value === "number")
                ? (args as number[]).map((value) => `${value * 8}px`).join(" ")
                : UNKNOWN,
        ),
        shape: {borderRadius: 4},
        typography: {fontFamily: '"Roboto", "Helvetica", "Arial", sans-serif'},
    };
}
