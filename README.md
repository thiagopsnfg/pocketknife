<p align="center">
  <img src="resources/pocketknife-icon.png" alt="Pocketknife" width="128" />
</p>

<h1 align="center">Pocketknife</h1>

<p align="center">
  Quality-of-life tools for Realms front-end development (Dashboard &amp; VLE), right inside VS Code:
  SVG icon preview and inline i18n translations.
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
- [i18n translation preview](#i18n-translation-preview)
  - [Inline preview](#inline-preview)
  - [Parameters](#parameters)
  - [Hover, go to definition and completion](#hover-go-to-definition-and-completion)
  - [Diagnostics](#diagnostics)
  - [How translations are evaluated](#how-translations-are-evaluated)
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

## i18n translation preview

Read the text, not the key. Like IntelliJ / Android Studio do with `@string/...` resources,
`i18n()` calls are displayed as the text they produce:

```jsx
// What is in the file
const title = useMemo(() => i18n("exam", {pluralize: true, capitalize: true}), [locale]);
const label = i18n("entity.add", {capitalize: true, entity: i18n("group")});

// What you see in the editor
const title = useMemo(() => "Provas", [locale]);
const label = "Adicionar grupo";
```

It works in any project with an i18n folder (by default `src/app/i18n`, configurable) containing
one file per locale (`pt-BR.jsx`, `en-US.jsx`, `es-ES.jsx`…) that exports an object of
translation functions — the setup used by the Dashboard and the VLE.

### Inline preview

Three modes, switched from the status bar (the `pt-BR` item), the command palette or
<kbd>Ctrl+K I</kbd>:

| Mode         | Behavior                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| `fold`       | Default. The whole call is shown as its translation. On the cursor line the code is revealed, with the translation next to it. |
| `annotation` | The code stays visible and the translation is shown after the call.                                       |
| `off`        | Nothing inline; hover only.                                                                               |

Multi-line calls are annotated at the end of the line holding the key. Calls nested in another
call (`entity: i18n("group")`) are part of the outer text. Missing keys are never folded, so they
stand out.

The status bar menu also selects the **preview locale** and the **realm** whose partials
(`i18n/partials/edusp.js`…) override translations. Editing a translation file — even before
saving — updates every preview.

### Parameters

Translations are real functions, so they are evaluated with the options of each call:

- literals (`capitalize: true`, `male: false`, `type: "multi"`) are passed as-is;
- nested translations (`entity: i18n("lesson")`) and file-level constants
  (`const entity = i18n("room")`) are resolved;
- runtime values (props, state…) become placeholders: `"Nenhuma {entity}"`,
  `"Questões do tipo {type}"`, `"Mínimo {options.width}x{options.height}"`;
- dynamic flags with a default (`male = false`) use the default, and the hover says so.

### Hover, go to definition and completion

- **Hover** any call to see the translation in every locale, with links to each definition, the
  evaluated options, the accepted params (`{entity = "", capitalize = false, male = false}`),
  placeholders and realm overrides. Markup (`<strong>`, `<br/>`) and JSX translations are rendered.
  Dynamic keys (`` i18n(`task.${type}.title`) ``) list the keys that match.
- <kbd>Ctrl</kbd>+click a key to open its translation in the preview locale.
- Typing `i18n("` or `<Translate id="` completes keys, previewing each one.

### Diagnostics

- **Missing keys** — keys that do not exist render as an empty string in the app. (When this was
  written, the Dashboard had 127 of them.)
- **Missing locales** — keys defined in some locales only.
- **`[object Object]`** — an object passed to a translation whose param is positional
  (`"entity.create.error": (entity = "") => …` called with `{entity: …}`) renders
  `"Erro ao criar [object Object]"`.

Disable with `pocketknife.i18n.diagnostics`.

### How translations are evaluated

Translation files are evaluated by the same sandboxed interpreter used by the icon preview: imports
are resolved through `jsconfig.json` / `tsconfig.json` paths (`@/i18n/commons`, `@/utils`…),
helpers such as `transform()` and `String.prototype.capitalize` work, and nothing from the project
is ever executed. Evaluation is lazy and cached; previews of a large page take a few milliseconds.

## Settings

| Setting                                      | Default                           | Description                                                        |
| -------------------------------------------- | --------------------------------- | ------------------------------------------------------------------ |
| `pocketknife.svgPreview.iconFolders`         | `["**/src/app/assets/icons/**"]`  | Glob patterns of icon folders (every file there gets the preview). |
| `pocketknife.svgPreview.detectMuiUsage`      | `true`                            | Enable the preview in files using `SvgIcon` / `createSvgIcon`.     |
| `pocketknife.svgPreview.includeMuiIconImports` | `true`                          | Also preview icons imported from `@mui/icons-material`.            |
| `pocketknife.svgPreview.followActiveEditor`  | `true`                            | Update the open preview when you switch files.                     |
| `pocketknife.svgPreview.defaultSize`         | `64`                              | Initial preview size in pixels.                                    |
| `pocketknife.i18n.enabled`                   | `true`                            | Enable the i18n preview.                                           |
| `pocketknife.i18n.inline`                    | `"fold"`                          | `fold`, `annotation` or `off`.                                     |
| `pocketknife.i18n.locale`                    | `"pt-BR"`                         | Preview locale.                                                    |
| `pocketknife.i18n.realm`                     | `""`                              | Realm partial applied to previews (e.g. `edusp`).                  |
| `pocketknife.i18n.maxLength`                 | `60`                              | Maximum length of inline translations.                             |
| `pocketknife.i18n.directories`               | `["src/app/i18n"]`                | i18n folders, relative to a project root.                          |
| `pocketknife.i18n.functions`                 | `["i18n"]`                        | Translation functions.                                             |
| `pocketknife.i18n.components`                | `["Translate"]`                   | Translation components (`<Translate id="key" />`).                 |
| `pocketknife.i18n.diagnostics`               | `true`                            | Report missing keys and `[object Object]` params.                  |

## Commands

| Command                          | Description                                    |
| -------------------------------- | ---------------------------------------------- |
| `Pocketknife: Preview SVG Icons` | Open the icon preview for the active file.     |
| `Pocketknife: i18n Preview Options` | Locale, realm and inline mode (also in the status bar). |
| `Pocketknife: Toggle i18n Inline Preview` | Cycle `fold` → `annotation` → `off` (<kbd>Ctrl+K I</kbd>). |
| `Pocketknife: Reload i18n Translations` | Re-evaluate translation files.            |

## Development

```bash
npm install
npm run compile      # build to dist/
npm test             # compile + unit tests (node --test)
npm run check        # Biome lint/format
```

Press <kbd>F5</kbd> (**Run Pocketknife**) to launch an Extension Development Host. See
[PUBLISHING.md](PUBLISHING.md) to build the `.vsix` and publish.
