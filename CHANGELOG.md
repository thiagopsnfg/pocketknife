# Changelog

## 0.2.0

- **i18n translation preview**: `i18n()` calls and `<Translate id>` are displayed as their
  translation, IntelliJ style (`fold`), or annotated after the call (`annotation`). The code is
  revealed on the cursor line.
- Translation functions are evaluated with each call's options: literals, nested `i18n()` and
  file-level constants are resolved; runtime values become `{placeholders}`.
- Hover with every locale, params, placeholders and realm overrides; <kbd>Ctrl</kbd>+click to the
  definition; key completion with preview.
- Diagnostics for missing keys/locales and objects passed to positional params (`[object Object]`).
- Status bar menu to pick the preview locale, the realm partial and the inline mode
  (<kbd>Ctrl+K I</kbd> toggles it). Unsaved edits of translation files update previews live.
- The static interpreter moved to a shared engine with ES module loading and
  `jsconfig`/`tsconfig` path aliases.

## 0.1.0

- **SVG icon preview**: eye button in the editor title bar for files inside icon folders
  (`**/src/app/assets/icons/**`) and files that use MUI `SvgIcon` / `createSvgIcon`.
- Supports `createSvgIcon`, `SvgIcon` components (with nested `<svg>`), raw `<svg>` components,
  `createElementNS` DOM builders, `@mui/icons-material` imports and plain `.svg` files.
- Static, sandboxed evaluation of dynamic icons: prop defaults, hooks, local constants, template
  literals, ternaries and MUI color helpers.
- Preview panel with live updates, props playground, background/color/size controls, jump to
  definition, copy SVG and diagnostics for unresolved values and invisible icons.
