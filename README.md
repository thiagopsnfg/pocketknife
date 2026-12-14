<p align="center">
  <img src="resources/pocketknife-icon.png" alt="Pocketknife" width="128" />
</p>

<h1 align="center">Pocketknife</h1>

<p align="center">
  Quality-of-life tools for Realms front-end development (Dashboard &amp; VLE), right inside VS Code.
</p>

<p align="center">
  <a href="https://github.com/thiagopsnfg/pocketknife/blob/main/LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square" /></a>
  <img alt="VS Code ^1.90.0" src="https://img.shields.io/badge/VS%20Code-%5E1.90.0-007ACC.svg?style=flat-square&logo=visualstudiocode&logoColor=white" />
  <img alt="MUI" src="https://img.shields.io/badge/MUI-SvgIcon-007FFF.svg?style=flat-square&logo=mui&logoColor=white" />
</p>

---

## Table of contents

- [SVG icon preview](#svg-icon-preview)
  - [Where the preview is available](#where-the-preview-is-available)
  - [Supported icon styles](#supported-icon-styles)
  - [The preview panel](#the-preview-panel)
  - [How it works (and why it is safe)](#how-it-works-and-why-it-is-safe)
- [Settings](#settings)
- [Commands](#commands)
- [Development](#development)

## SVG icon preview

Identify an icon without leaving the editor or reaching for external tools. Open any icon file
and click the **eye** button in the editor title bar: a panel opens beside the editor with every
icon defined in the file, rendered exactly like MUI renders it.

### Where the preview is available

The eye button shows up in the editor title bar when:

1. The file is inside an icon folder — by default `**/src/app/assets/icons/**`
   (configurable with `pocketknife.svgPreview.iconFolders`). This includes plain `.svg` files.
2. The file uses MUI's `SvgIcon` or `createSvgIcon` anywhere (e.g. icons declared inside a page
   or a component folder). CSS selectors such as `.MuiSvgIcon-root` do **not** count.

You can also run **Pocketknife: Preview SVG Icons** from the command palette.

### Supported icon styles

| Style                         | Example                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| `createSvgIcon`               | `createSvgIcon(<svg viewBox="0 0 24 24">…</svg>, "Eye")`, bare `<path>`s, fragments or arrays |
| `SvgIcon` components          | `({active = false, ...props}) => <SvgIcon {...props}>…</SvgIcon>`       |
| `SvgIcon` with an `<svg>` child | The child `<svg>` attributes win, just like in MUI                      |
| Raw `<svg>` components        | `styled((props) => <svg {...props}>…</svg>)`                            |
| DOM builders                  | Functions using `document.createElementNS(…, "svg")`                   |
| `@mui/icons-material` imports | `import CloseIcon from "@mui/icons-material/Close"` (resolved from `node_modules`) |
| `.svg` files                  | Any SVG file inside an icon folder                                      |

Dynamic code is resolved whenever possible: prop defaults, `useMemo`/`useId`, local constants,
template literals (gradient ids such as `url(#${id})`), ternaries, `.map()`, MUI color helpers
(`alpha`, `darken`, `lighten`) and other icons used inside an icon. Values that depend on runtime
data (e.g. `theme.palette.primary.main`) are omitted and reported in the card.

### The preview panel

- **Live**: updates as you type; while the file has a syntax error, the last valid render stays on screen.
- **Follows the active editor**: switching to another icon file updates the panel.
- **Props playground**: props with primitive defaults (`active = false`, `color = "#CE0843"`)
  become controls (checkbox, color picker, text/number field) so you can see every state.
- **Backgrounds**: editor theme, light, dark or checkerboard — useful for white icons.
- **`currentColor`**: pick the color used by `currentColor` (defaults to the editor foreground).
- **Size**: 12 px up to 256 px.
- **Jump to code**: click an icon (or its name) to go to its definition.
- **Copy**: copy the standalone SVG markup or the icon name.
- **Diagnostics**: each card warns about unresolved dynamic values and icons that paint nothing
  (e.g. `fill="none"` with no stroke), so broken icons are easy to spot.

### How it works (and why it is safe)

The file is parsed with Babel and evaluated by a small **static interpreter** — your code is never
executed with Node.js or a browser:

- only pure built-ins are available (`Math`, `Object.entries`, string/array helpers, React hooks
  stubs, a fake `document` for SVG builders); there is no file system, network or `process` access;
- every evaluation has a step budget, so infinite loops cannot freeze the editor;
- icons are displayed as images (`<img src="data:image/svg+xml…">`) inside a webview with a strict
  Content Security Policy, and `<script>` tags / `on*` handlers are stripped.

## Settings

| Setting                                      | Default                           | Description                                                        |
| -------------------------------------------- | --------------------------------- | ------------------------------------------------------------------ |
| `pocketknife.svgPreview.iconFolders`         | `["**/src/app/assets/icons/**"]`  | Glob patterns of icon folders (every file there gets the preview). |
| `pocketknife.svgPreview.detectMuiUsage`      | `true`                            | Enable the preview in files using `SvgIcon` / `createSvgIcon`.     |
| `pocketknife.svgPreview.includeMuiIconImports` | `true`                          | Also preview icons imported from `@mui/icons-material`.            |
| `pocketknife.svgPreview.followActiveEditor`  | `true`                            | Update the open preview when you switch files.                     |
| `pocketknife.svgPreview.defaultSize`         | `64`                              | Initial preview size in pixels.                                    |

## Commands

| Command                          | Description                                    |
| -------------------------------- | ---------------------------------------------- |
| `Pocketknife: Preview SVG Icons` | Open the icon preview for the active file.     |

## Development

```bash
npm install
npm run compile      # build to dist/
npm test             # compile + unit tests (node --test)
npm run check        # Biome lint/format
```

Press <kbd>F5</kbd> (**Run Pocketknife**) to launch an Extension Development Host. See
[PUBLISHING.md](PUBLISHING.md) to build the `.vsix` and publish.
