/** Matches real usages of MUI `SvgIcon` / `createSvgIcon` (not `MuiSvgIcon-root` class names). */
const MUI_SVG_USAGE =
    /\bcreateSvgIcon\b|<SvgIcon\b|\bimport\s+SvgIcon\b|from\s+["']@mui\/(?:material|joy)\/SvgIcon["']|import\s*\{[^}]*\bSvgIcon\b[^}]*\}\s*from\s*["']@mui\//;

export const SCRIPT_LANGUAGES = new Set([
    "javascript",
    "javascriptreact",
    "typescript",
    "typescriptreact",
]);

export function usesMuiSvgIcon(text: string): boolean {
    return MUI_SVG_USAGE.test(text);
}

export function isSvgFileName(fileName: string): boolean {
    return /\.svg$/i.test(fileName);
}
