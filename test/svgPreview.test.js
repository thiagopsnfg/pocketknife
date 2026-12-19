const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {extractIcons} = require("../dist/svgPreview/extract");
const {usesMuiSvgIcon} = require("../dist/svgPreview/detect");
const {MuiIconResolver} = require("../dist/svgPreview/muiResolver");
const {ModuleResolver} = require("../dist/engine/resolve");

const extract = (code, options = {}) =>
    extractIcons(code, {fileName: "Icon.jsx", ...options});
const only = (code, options) => {
    const {icons, error} = extract(code, options);
    assert.equal(error, undefined);
    assert.equal(
        icons.length,
        1,
        `expected one icon, got ${icons.map((icon) => icon.name).join(", ")}`,
    );
    return icons[0];
};

test("createSvgIcon with an <svg> child merges its attributes like MUI (no default fill)", () => {
    const icon = only(`
        import {createSvgIcon} from "@mui/material/utils";
        const Eye = createSvgIcon(
            <svg width="24" height="24" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M1 1L3 3" strokeWidth="1.5" strokeLinecap="round" stroke="currentColor" />
            </svg>,
            "Eye",
        );
        export default Eye;
    `);
    assert.equal(icon.kind, "createSvgIcon");
    assert.equal(icon.name, "Eye");
    assert.equal(icon.line, 3);
    assert.match(
        icon.svg,
        /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 20 20"/,
    );
    assert.match(icon.svg, /fill="none"/);
    assert.doesNotMatch(icon.svg, /fill="currentColor"/);
    assert.match(
        icon.svg,
        /<path d="M1 1L3 3" stroke-width="1.5" stroke-linecap="round" stroke="currentColor"\/>/,
    );
});

test("createSvgIcon with bare paths/fragments defaults to a 24x24 currentColor icon", () => {
    const {icons} = extract(`
        import createSvgIcon from "@mui/material/utils/createSvgIcon";
        export const A = createSvgIcon(<path d="M0 0h24v24H0z" />, "A");
        export const B = createSvgIcon([<circle key="c" cx="12" cy="12" r="4" />, <path key="p" d="M1 1" />], "B");
        export const C = createSvgIcon(<><rect width="4" height="4" /></>, "C");
    `);
    assert.deepEqual(
        icons.map((icon) => icon.name),
        ["A", "B", "C"],
    );
    for (const icon of icons) {
        assert.match(icon.svg, /viewBox="0 0 24 24" fill="currentColor"/);
    }
    assert.match(icons[1].svg, /<circle cx="12" cy="12" r="4"\/><path d="M1 1"\/>/);
});

const ACCOUNT_BALANCE = `
    import {useMemo} from "react";
    import SvgIcon from "@mui/material/SvgIcon";

    const AccountBalance = ({active = false, ...props}) => {
        const gradientId = useMemo(() => \`icon-gradient-\${Math.random().toString(36).substr(2, 9)}\`, []);
        const backgroundColor = active ? "#FBC02D" : "#99B3F1";
        return (
            <SvgIcon {...props} viewBox="0 0 70 71" fontSize="inherit">
                <defs><linearGradient id={gradientId}><stop stopColor={backgroundColor} /></linearGradient></defs>
                <path d="M0 0" fill={\`url(#\${gradientId})\`} />
            </SvgIcon>
        );
    };
    export default AccountBalance;
`;

test("SvgIcon components resolve prop defaults, hooks and template literals", () => {
    const icon = only(ACCOUNT_BALANCE);
    assert.equal(icon.kind, "SvgIcon");
    assert.equal(icon.name, "AccountBalance");
    assert.deepEqual(icon.controls, [
        {name: "active", type: "boolean", defaultValue: false},
    ]);
    assert.match(icon.svg, /viewBox="0 0 70 71" fill="currentColor"/);
    assert.doesNotMatch(icon.svg, /fontSize|font-size/);
    assert.match(icon.svg, /stop-color="#99B3F1"/);
    const id = /<linearGradient id="([^"]+)"/.exec(icon.svg)[1];
    assert.ok(
        icon.svg.includes(`fill="url(#${id})"`),
        "gradient reference must match its id",
    );
    assert.deepEqual(icon.warnings, []);
});

test("prop overrides from the panel re-render the icon", () => {
    const icon = only(ACCOUNT_BALANCE, {
        overrides: {"SvgIcon:AccountBalance:0": {active: true}},
    });
    assert.match(icon.svg, /stop-color="#FBC02D"/);
});

test("an <svg> nested in SvgIcon wins, as in MUI", () => {
    const icon = only(`
        import SvgIcon from "@mui/material/SvgIcon";
        const Personas = ({color = "currentColor", sx, ...props}) => (
            <SvgIcon viewBox="0 0 56 56" sx={sx} {...props}>
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
                    <path d="M1 1" stroke={color} />
                </svg>
            </SvgIcon>
        );
        export default Personas;
    `);
    assert.match(icon.svg, /viewBox="0 0 24 24" fill="none"/);
    assert.doesNotMatch(icon.svg, /0 0 56 56/);
    assert.match(icon.svg, /stroke="currentColor"/);
    assert.deepEqual(icon.controls, [
        {name: "color", type: "string", defaultValue: "currentColor"},
    ]);
});

test("raw <svg> wrapped by styled() is previewed with the file name for default exports", () => {
    const icon = only(
        `
        import {styled} from "@mui/material/styles";
        export default styled((props) => (
            <svg width="18px" height="18px" viewBox="0 0 18 18" {...props}><path fill="#EA4335" d="M9 3z" /></svg>
        ))\`\`;
    `,
        {fileName: "/x/Google.jsx"},
    );
    assert.equal(icon.kind, "svg");
    assert.equal(icon.name, "Google");
    assert.match(icon.svg, /<path fill="#EA4335" d="M9 3z"\/>/);
});

test("imperative createElementNS builders are executed in the sandboxed interpreter", () => {
    const icon = only(`
        export function createAudioFileSvgElement(svgProps = {}, pathProps = {}) {
            const svgElement = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svgElement.setAttribute("viewBox", "0 0 24 24");
            for (const [key, value] of Object.entries(svgProps)) svgElement.setAttribute(key, value);
            const lines = [{x1: "7", y1: "10"}, {x1: "7", y1: "14"}];
            for (const {x1, y1} of lines) {
                const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
                line.setAttribute("x1", x1);
                line.setAttribute("y1", y1);
                svgElement.appendChild(line);
            }
            return svgElement;
        }
    `);
    assert.equal(icon.kind, "dom");
    assert.equal(icon.name, "createAudioFileSvgElement");
    assert.equal(
        icon.svg,
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><line x1="7" y1="10"/><line x1="7" y1="14"/></svg>',
    );
});

test("warns when an icon paints nothing (fill none without stroke), ignoring <defs> content", () => {
    const {icons} = extract(`
        import {createSvgIcon} from "@mui/material/utils";
        export const Ghost = createSvgIcon(
            <svg viewBox="0 0 28 28" fill="none"><defs><path id="p" fill="red" d="M0 0" /></defs><path d="M1 1" /></svg>,
            "Ghost",
        );
        export const Outline = createSvgIcon(
            <svg viewBox="0 0 28 28" fill="none"><g stroke="currentColor"><path d="M1 1" /></g></svg>,
            "Outline",
        );
        export const Styled = createSvgIcon(<path style={{fill: "none"}} d="M1 1" />, "Styled");
    `);
    assert.deepEqual(icons[0].warnings, [
        'Nothing is painted: every shape ends up with fill="none" and no stroke.',
    ]);
    assert.deepEqual(icons[1].warnings, []);
    assert.equal(icons[2].warnings.length, 1);
});

test("unresolvable values are omitted with a warning instead of failing", () => {
    const icon = only(`
        import SvgIcon from "@mui/material/SvgIcon";
        import {useBrand} from "some-design-system";
        export const Dot = () => {
            const brand = useBrand();
            return <SvgIcon><circle cx="12" cy="12" r="6" fill={brand.primary} /></SvgIcon>;
        };
    `);
    assert.match(icon.svg, /<circle cx="12" cy="12" r="6"\/>/);
    assert.deepEqual(icon.warnings, [
        "1 dynamic value could not be resolved and was omitted.",
    ]);
});

test("useTheme() returns MUI's default theme and SvgIcon palette colors are applied", () => {
    const icon = only(`
        import SvgIcon from "@mui/material/SvgIcon";
        import {useTheme} from "@mui/material/styles";
        export const Dot = () => {
            const theme = useTheme();
            return (
                <SvgIcon color="error">
                    <circle cx="12" cy="12" r="6" fill={theme.palette.primary.main} />
                </SvgIcon>
            );
        };
    `);
    assert.match(icon.svg, /<circle cx="12" cy="12" r="6" fill="#1976d2"\/>/);
    assert.equal(icon.color, "#d32f2f");
    assert.deepEqual(icon.warnings, []);
});

/** A project on disk with a jsconfig alias and a `useThemeColor` hook (like the dashboard). */
function themeColorProject() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pk-theme-color-"));
    const write = (file, content) => {
        fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
        fs.writeFileSync(path.join(root, file), content);
    };
    write(
        "jsconfig.json",
        `{"compilerOptions": {"baseUrl": ".", "paths": {"@/*": ["./src/app/*"]}}}`,
    );
    write(
        "src/app/assets/icons/hooks/useThemeColor.js",
        `
        import {useMemo} from "react";
        import {useTheme} from "@mui/material/styles";
        const SVG_ICON_COLORS = ["inherit", "action", "disabled"];
        const useThemeColor = (color) => {
            const theme = useTheme();
            const isThemeColor = useMemo(
                () => !color || SVG_ICON_COLORS.includes(color) || Boolean(theme.palette[color]),
                [color, theme],
            );
            return useMemo(
                () => ({
                    svgIconColor: isThemeColor ? color : undefined,
                    accentColor: isThemeColor ? "currentColor" : color,
                }),
                [isThemeColor, color],
            );
        };
        export default useThemeColor;
    `,
    );
    const file = path.join(root, "src/app/assets/icons/Bank.jsx");
    const code = `
        import SvgIcon from "@mui/material/SvgIcon";
        import useThemeColor from "@/assets/icons/hooks/useThemeColor";
        const Bank = ({color, sx, ...props}) => {
            const {svgIconColor, accentColor} = useThemeColor(color);
            return (
                <SvgIcon viewBox="0 0 56 56" sx={sx} color={svgIconColor} {...props}>
                    <path d="M1 1" stroke="currentColor" fill="none" />
                    <path d="M2 2" stroke={accentColor} fill="none" />
                </SvgIcon>
            );
        };
        export default Bank;
    `;
    const resolver = new ModuleResolver();
    const moduleHost = {
        readFile: (target) => {
            try {
                return fs.readFileSync(target, "utf8");
            } catch {
                return undefined;
            }
        },
        resolve: (source, fromFile) => resolver.resolve(source, fromFile),
    };
    return {root, file, code, moduleHost};
}

test("local imports (jsconfig aliases) are evaluated: dynamic theme colors resolve", () => {
    const {root, file, code, moduleHost} = themeColorProject();
    try {
        const render = (color) =>
            extractIcons(code, {
                fileName: file,
                moduleHost,
                overrides: color === undefined ? {} : {"SvgIcon:Bank:0": {color}},
            });

        const plain = render();
        const [icon] = plain.icons;
        assert.deepEqual(icon.warnings, []);
        assert.deepEqual(icon.controls, [
            {name: "color", type: "color", defaultValue: ""},
        ]);
        assert.match(icon.svg, /<path d="M2 2" stroke="currentColor" fill="none"\/>/);
        assert.deepEqual(plain.dependencies, [
            path.join(root, "src/app/assets/icons/hooks/useThemeColor.js"),
        ]);

        // A CSS color is only applied to the accent strokes.
        const custom = render("#ff0000").icons[0];
        assert.match(custom.svg, /<path d="M1 1" stroke="currentColor" fill="none"\/>/);
        assert.match(custom.svg, /<path d="M2 2" stroke="#ff0000" fill="none"\/>/);

        // A palette color goes to SvgIcon (whole icon), as in MUI.
        const themed = render("primary").icons[0];
        assert.equal(themed.color, "#1976d2");
        assert.match(themed.svg, /<path d="M2 2" stroke="currentColor" fill="none"\/>/);

        // Without a module host, local imports stay unknown (previous behavior).
        const offline = extractIcons(code, {fileName: file}).icons[0];
        assert.equal(offline.warnings.length, 1);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});

test("finds every icon of a page component, naming JSX attribute slots", () => {
    const {icons} = extract(
        `
        import SvgIcon from "@mui/material/SvgIcon";
        import Button from "@mui/material/Button";
        export default function Toolbar({active}) {
            if (!active) return null;
            return (
                <>
                    <Button startIcon={<SvgIcon><path d="M1 1" /></SvgIcon>}>Save</Button>
                    {active ? <svg viewBox="0 0 10 10"><rect width="1" height="1" /></svg> : null}
                </>
            );
        }
    `,
        {fileName: "/x/Toolbar.jsx"},
    );
    assert.deepEqual(
        icons.map((icon) => [icon.kind, icon.name]),
        [
            ["SvgIcon", "Toolbar › startIcon"],
            ["svg", "Toolbar"],
        ],
    );
    assert.ok(icons.every((icon) => icon.svg && !icon.error));
});

test("@mui/icons-material imports (ESM and CommonJS builds) are resolved and previewed", () => {
    const esm = `import createSvgIcon from "./utils/createSvgIcon.mjs";
        import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
        export default createSvgIcon(/*#__PURE__*/_jsxs("g", {children: [_jsx("circle", {cx: "1", cy: "1", r: "1"}), _jsx("path", {d: "M2 2"})]}), 'Badge');`;
    const cjs = `"use strict";
        var _interopRequireDefault = require("@babel/runtime/helpers/interopRequireDefault").default;
        Object.defineProperty(exports, "__esModule", { value: true });
        exports.default = void 0;
        var _createSvgIcon = _interopRequireDefault(require("./utils/createSvgIcon"));
        var _jsxRuntime = require("react/jsx-runtime");
        var _default = exports.default = (0, _createSvgIcon.default)(/*#__PURE__*/(0, _jsxRuntime.jsx)("path", {d: "M19 13h-6z"}), 'Add');`;
    const sources = {Badge: esm, Add: cjs};
    const {icons} = extract(
        `import BadgeIcon from "@mui/icons-material/Badge";
         import {Add, Missing} from "@mui/icons-material";
         import SvgIcon from "@mui/material/SvgIcon";
         export const Wrapped = () => <SvgIcon><BadgeIcon /></SvgIcon>;`,
        {resolveMuiIcon: (name) => sources[name]},
    );
    const byName = Object.fromEntries(icons.map((icon) => [icon.name, icon]));
    assert.equal(byName.BadgeIcon.kind, "mui");
    assert.equal(byName.BadgeIcon.source, "@mui/icons-material/Badge");
    assert.match(
        byName.BadgeIcon.svg,
        /fill="currentColor"><g><circle cx="1" cy="1" r="1"\/><path d="M2 2"\/><\/g>/,
    );
    assert.match(byName.Add.svg, /<path d="M19 13h-6z"\/>/);
    assert.equal(
        byName.Missing.error,
        "Could not find @mui/icons-material/Missing in node_modules.",
    );
    assert.match(
        byName.Wrapped.svg,
        /<svg viewBox="0 0 24 24" fill="currentColor"><g><circle/,
    );
    assert.deepEqual(
        extract("import Add from '@mui/icons-material/Add';", {includeMuiImports: false})
            .icons,
        [],
    );
});

test("MuiIconResolver finds icons in the closest node_modules (.mjs, esm/ and CJS layouts)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pocketknife-"));
    try {
        const pkg = path.join(root, "node_modules", "@mui", "icons-material");
        fs.mkdirSync(path.join(pkg, "esm"), {recursive: true});
        fs.writeFileSync(path.join(pkg, "Add.mjs"), "mjs");
        fs.writeFileSync(path.join(pkg, "esm", "Close.js"), "esm");
        fs.writeFileSync(path.join(pkg, "Home.js"), "cjs");
        const file = path.join(root, "src", "app", "Page.jsx");
        const resolver = new MuiIconResolver();
        assert.equal(resolver.resolve(file, "Add"), "mjs");
        assert.equal(resolver.resolve(file, "Close"), "esm");
        assert.equal(resolver.resolve(file, "Home"), "cjs");
        assert.equal(resolver.resolve(file, "Nope"), undefined);
        assert.equal(resolver.resolve(file, "../../etc/passwd"), undefined);
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});

test("raw .svg files are previewed as-is, without scripts", () => {
    const {icons} = extractIcons(
        '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="2" height="2"/></svg>',
        {fileName: "/x/Cronômetro Preenchido.svg"},
    );
    assert.equal(icons[0].kind, "file");
    assert.equal(icons[0].name, "Cronômetro Preenchido");
    assert.equal(
        icons[0].svg,
        '<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></svg>',
    );
});

test("evaluation is sandboxed: no host access, bounded loops, no event handlers", () => {
    const {icons} = extract(`
        import SvgIcon from "@mui/material/SvgIcon";
        export const Loop = () => {
            const spin = (() => { let i = 0; while (true) { i++; } })();
            return <SvgIcon><path d="M0 0" /></SvgIcon>;
        };
        export function createSpinSvgElement() {
            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            for (;;) svg.setAttribute("x", "1");
        }
        export const Escape = () => {
            const ctor = ({}).constructor;
            const leaked = typeof process === "undefined" ? "safe" : "leaked";
            return (
                <svg viewBox="0 0 1 1" onClick={() => alert(1)} data-ctor={ctor} data-leak={leaked}>
                    <script>alert(1)</script>
                    <path d="M0 0" />
                </svg>
            );
        };
    `);
    assert.equal(icons[0].name, "Loop");
    assert.match(
        icons[0].svg,
        /<path d="M0 0"\/>/,
        "a runaway hook must not prevent the preview",
    );
    assert.equal(icons[1].error, "The icon is too complex to evaluate statically.");
    const sandboxed = icons[2];
    assert.doesNotMatch(sandboxed.svg, /onClick|script|data-ctor/);
    assert.doesNotMatch(sandboxed.svg, /leaked/);
    assert.match(sandboxed.svg, /<path d="M0 0"\/>/);
});

test("syntax errors are reported instead of throwing", () => {
    const broken = extract("export const = ;;; <<<");
    assert.match(broken.error ?? "", /Syntax error/);
});

test("TypeScript components are supported", () => {
    const icon = only(
        `import SvgIcon, {type SvgIconProps} from "@mui/material/SvgIcon";
         export const Star = ({filled = true, ...props}: SvgIconProps & {filled?: boolean}) => (
             <SvgIcon {...(props as SvgIconProps)}>
                 <path d="M1 1" fill={filled ? "gold" : "none"} />
             </SvgIcon>
         );`,
        {fileName: "Star.tsx"},
    );
    assert.match(icon.svg, /fill="gold"/);
});

test("detects MUI SvgIcon usage but not MuiSvgIcon class names", () => {
    assert.equal(usesMuiSvgIcon('import SvgIcon from "@mui/material/SvgIcon";'), true);
    assert.equal(
        usesMuiSvgIcon('import {createSvgIcon} from "@mui/material/utils";'),
        true,
    );
    assert.equal(usesMuiSvgIcon('import {Box, SvgIcon} from "@mui/material";'), true);
    assert.equal(usesMuiSvgIcon('sx={{"& .MuiSvgIcon-root": {fontSize: 16}}}'), false);
    assert.equal(usesMuiSvgIcon("const svgIconClasses = {};"), false);
});
