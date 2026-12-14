# Changelog

## 0.1.0

- **SVG icon preview**: eye button in the editor title bar for files inside icon folders
  (`**/src/app/assets/icons/**`) and files that use MUI `SvgIcon` / `createSvgIcon`.
- Supports `createSvgIcon`, `SvgIcon` components (with nested `<svg>`), raw `<svg>` components,
  `createElementNS` DOM builders, `@mui/icons-material` imports and plain `.svg` files.
- Static, sandboxed evaluation of dynamic icons: prop defaults, hooks, local constants, template
  literals, ternaries and MUI color helpers.
- Preview panel with live updates, props playground, background/color/size controls, jump to
  definition, copy SVG and diagnostics for unresolved values and invisible icons.
