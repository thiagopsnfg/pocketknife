import * as path from "node:path";
import {parse, type ParserPlugin} from "@babel/parser";
import type * as t from "@babel/types";
import {Scope} from "../engine/scope";
import {ModuleLoader, type ModuleHost} from "../engine/modules";
import {muiColorHelpers, muiDefaultTheme} from "./colors";
import {Interpreter, BudgetExceeded, unwrapExport} from "../engine/interpreter";
import {renderSvg, sanitizeSvgFile} from "./serialize";
import {
    UNKNOWN,
    Builtin,
    Closure,
    SVG_ICON,
    isPlainObject,
    IconComponent,
    StyledFactory,
    type FunctionNode,
} from "../engine/values";

export type IconKind = "createSvgIcon" | "SvgIcon" | "svg" | "dom" | "mui" | "file";

export type ControlType = "boolean" | "number" | "string" | "color";

export interface IconControl {
    name: string;
    type: ControlType;
    defaultValue: string | number | boolean;
}

export interface ExtractedIcon {
    /** Stable id (survives edits that shift positions) used to keep per-icon prop overrides. */
    id: string;
    name: string;
    kind: IconKind;
    /** 1-based line of the icon definition. */
    line: number;
    column: number;
    svg?: string;
    /** Color applied to `currentColor` by the icon itself (e.g. `htmlColor`). */
    color?: string;
    error?: string;
    warnings: string[];
    controls: IconControl[];
    /** Module the icon comes from (MUI icons). */
    source?: string;
}

export interface ExtractOptions {
    fileName: string;
    /** Prop overrides per icon id, set from the preview panel. */
    overrides?: Record<string, Record<string, unknown>>;
    includeMuiImports?: boolean;
    /** Returns the source code of an `@mui/icons-material` icon module, if installed. */
    resolveMuiIcon?: (iconName: string) => string | undefined;
    /**
     * Reads and resolves project modules, so local imports (relative paths and `jsconfig` aliases,
     * e.g. a `useThemeColor` hook) are evaluated instead of being treated as unknown.
     */
    moduleHost?: ModuleHost;
}

export interface ExtractResult {
    icons: ExtractedIcon[];
    error?: string;
    /** Project files read to evaluate the icons (the preview depends on them). */
    dependencies?: string[];
}

const MUI_ICONS_SOURCE = /^@mui\/icons-material(?:\/esm)?(?:\/([A-Z][A-Za-z0-9]*))?$/;
const SVG_ICON_SOURCE = /^@mui\/(?:material|joy)\/SvgIcon(?:\/index(?:\.m?js)?)?$/;
const MUI_BARREL_SOURCE =
    /^@mui\/(?:material|joy|material\/utils|icons-material\/utils|system|material\/styles)$/;
const CREATE_SVG_ICON_SOURCE = /createSvgIcon(?:\.m?js)?$/;
const REACT_SOURCE = /^react(?:\/jsx-runtime|\/jsx-dev-runtime)?$/;
const STYLED_SOURCE =
    /^(?:@mui\/(?:material|system)(?:\/styles)?|@emotion\/styled|styled-components)$/;
const MUI_STYLES_SOURCE = /^@mui\/(?:material|system)(?:\/styles|\/colorManipulator)?$/;
const COLOR_VALUE = /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl)a?\(.*\))$/i;
const SKIP_KEYS = new Set([
    "loc",
    "start",
    "end",
    "extra",
    "leadingComments",
    "trailingComments",
    "innerComments",
    "range",
]);

interface Candidate {
    kind: Exclude<IconKind, "file" | "mui">;
    node: t.Node;
}

/** Extracts every previewable icon of a source file. */
export function extractIcons(code: string, options: ExtractOptions): ExtractResult {
    if (/\.svg$/i.test(options.fileName)) return extractSvgFile(code, options.fileName);

    let ast: t.File;
    try {
        ast = parse(code, {
            sourceType: "unambiguous",
            errorRecovery: true,
            allowReturnOutsideFunction: true,
            allowAwaitOutsideFunction: true,
            allowImportExportEverywhere: true,
            plugins: parserPlugins(options.fileName),
        });
    } catch (error) {
        return {icons: [], error: `Syntax error: ${(error as Error).message}`};
    }
    return new FileExtractor(ast, options).run();
}

function parserPlugins(fileName: string): ParserPlugin[] {
    const extension = path.extname(fileName).toLowerCase();
    if (extension === ".ts" || extension === ".mts" || extension === ".cts")
        return ["typescript"];
    if (extension === ".tsx") return ["typescript", "jsx"];
    return ["jsx"];
}

function extractSvgFile(code: string, fileName: string): ExtractResult {
    const svg = sanitizeSvgFile(code);
    const name = path.basename(fileName).replace(/\.svg$/i, "");
    if (!/<svg[\s>]/i.test(svg)) {
        return {icons: [], error: "This file does not contain an <svg> element."};
    }
    return {
        icons: [
            {
                id: "file:0",
                name,
                kind: "file",
                line: 1,
                column: 1,
                svg,
                warnings: [],
                controls: [],
            },
        ],
    };
}

class FileExtractor {
    private readonly parents = new WeakMap<t.Node, t.Node>();
    private readonly interpreter = new Interpreter();
    private readonly moduleScope: Scope;
    private readonly loader?: ModuleLoader;
    private readonly svgIconNames = new Set<string>(["SvgIcon"]);
    /** Locals imported from project files (loaded lazily, on first use). */
    private readonly projectImports = new Set<string>();
    private readonly muiImports: Array<{
        local: string;
        icon: string;
        source: string;
        node: t.Node;
    }> = [];
    private readonly react = this.interpreter.reactNamespace();
    private readonly createSvgIcon = new Builtin(
        "createSvgIcon",
        ([element, name]) =>
            new IconComponent(element, typeof name === "string" ? name : undefined),
    );
    private readonly styled = new Builtin(
        "styled",
        ([component]) => new StyledFactory(component),
    );
    private readonly colorHelpers = muiColorHelpers();
    private readonly useTheme = new Builtin("useTheme", () => muiDefaultTheme());
    private readonly muiCache = new Map<string, IconComponent | undefined>();

    constructor(
        private readonly ast: t.File,
        private readonly options: ExtractOptions,
    ) {
        this.moduleScope = new Scope(this.interpreter.globals);
        if (options.moduleHost) {
            this.loader = new ModuleLoader(
                this.interpreter,
                options.moduleHost,
                (source, imported) => this.packageBinding(source, imported),
            );
        }
        this.indexParents(ast, undefined);
    }

    run(): ExtractResult {
        this.declareModule();
        const candidates = this.findCandidates();
        const icons: ExtractedIcon[] = [];
        const seen = new Map<string, number>();
        const nextId = (kind: IconKind, name: string) => {
            const key = `${kind}:${name}`;
            const count = seen.get(key) ?? 0;
            seen.set(key, count + 1);
            return `${key}:${count}`;
        };

        const entries: Array<{start: number; build: () => ExtractedIcon}> = [];
        if (this.options.includeMuiImports !== false) {
            for (const item of this.muiImports) {
                entries.push({
                    start: item.node.start ?? 0,
                    build: () => this.buildMuiIcon(item, nextId),
                });
            }
        }
        for (const candidate of candidates) {
            entries.push({
                start: candidate.node.start ?? 0,
                build: () => this.buildIcon(candidate, nextId),
            });
        }
        entries.sort((a, b) => a.start - b.start);
        for (const entry of entries) icons.push(entry.build());
        const dependencies = this.loader?.loadedFiles();
        return dependencies?.length ? {icons, dependencies} : {icons};
    }

    // ------------------------------------------------------------------- AST utils

    private indexParents(node: t.Node, parent: t.Node | undefined): void {
        if (parent) this.parents.set(node, parent);
        for (const key of Object.keys(node)) {
            if (SKIP_KEYS.has(key)) continue;
            const value = (node as unknown as Record<string, unknown>)[key];
            if (Array.isArray(value)) {
                for (const item of value) if (isNode(item)) this.indexParents(item, node);
            } else if (isNode(value)) {
                this.indexParents(value, node);
            }
        }
    }

    private ancestors(node: t.Node): t.Node[] {
        const out: t.Node[] = [];
        let current = this.parents.get(node);
        while (current) {
            out.unshift(current);
            current = this.parents.get(current);
        }
        return out;
    }

    // -------------------------------------------------------------- module scope

    private declareModule(): void {
        const program = this.ast.program;
        this.moduleScope.declare(
            "require",
            new Builtin("require", ([source]) =>
                typeof source === "string" ? this.importBinding(source, "*") : UNKNOWN,
            ),
        );
        this.moduleScope.declare("exports", {});
        this.moduleScope.declare("module", {exports: {}});
        for (const statement of program.body) {
            if (statement.type === "ImportDeclaration") {
                this.declareImport(statement);
                continue;
            }
            const declaration = unwrapExport(statement);
            if (!declaration) continue;
            if (declaration.type === "FunctionDeclaration" && declaration.id) {
                this.moduleScope.declare(
                    declaration.id.name,
                    new Closure(declaration, this.moduleScope, declaration.id.name),
                );
            } else if (declaration.type === "VariableDeclaration") {
                for (const declarator of declaration.declarations)
                    this.declareLazyDeclarator(declarator);
            }
        }
    }

    private declareLazyDeclarator(declarator: t.VariableDeclarator): void {
        const names = patternNames(declarator.id);
        if (declarator.id.type === "Identifier") {
            const name = declarator.id.name;
            this.moduleScope.declareLazy(name, () =>
                this.interpreter.evaluate(declarator.init, this.moduleScope),
            );
            return;
        }
        let resolved: Scope | undefined;
        const resolve = () => {
            if (!resolved) {
                resolved = new Scope();
                const value = this.interpreter.evaluate(
                    declarator.init,
                    this.moduleScope,
                );
                this.interpreter.bindPattern(declarator.id, value, resolved, "declare");
            }
            return resolved;
        };
        for (const name of names)
            this.moduleScope.declareLazy(name, () => resolve().lookup(name));
    }

    private declareImport(statement: t.ImportDeclaration): void {
        if (statement.importKind === "type") return;
        const source = statement.source.value;
        const muiMatch = MUI_ICONS_SOURCE.exec(source);
        for (const specifier of statement.specifiers) {
            const local = specifier.local.name;
            let imported: string;
            if (specifier.type === "ImportDefaultSpecifier") imported = "default";
            else if (specifier.type === "ImportNamespaceSpecifier") imported = "*";
            else {
                if (specifier.importKind === "type") continue;
                imported =
                    specifier.imported.type === "Identifier"
                        ? specifier.imported.name
                        : specifier.imported.value;
            }

            if (muiMatch) {
                const icon = muiMatch[1]
                    ? imported === "default"
                        ? muiMatch[1]
                        : undefined
                    : imported;
                if (icon && /^[A-Z]/.test(icon)) {
                    this.muiImports.push({
                        local,
                        icon,
                        source: `@mui/icons-material/${icon}`,
                        node: specifier,
                    });
                    this.moduleScope.declareLazy(
                        local,
                        () => this.resolveMuiComponent(icon) ?? UNKNOWN,
                    );
                    continue;
                }
            }
            const value = this.packageBinding(source, imported);
            if (value !== undefined) {
                if (value === SVG_ICON) this.svgIconNames.add(local);
                this.moduleScope.declare(local, value);
            } else if (this.loader) {
                const loader = this.loader;
                this.projectImports.add(local);
                this.moduleScope.declareLazy(local, () =>
                    loader.importBinding(source, imported, this.options.fileName),
                );
            } else {
                this.moduleScope.declare(local, UNKNOWN);
            }
        }
    }

    private importBinding(source: string, imported: string): unknown {
        const value = this.packageBinding(source, imported);
        if (value !== undefined) return value;
        return (
            this.loader?.importBinding(source, imported, this.options.fileName) ?? UNKNOWN
        );
    }

    /** Whether `source` is a package the evaluator emulates instead of reading its files. */
    private isEmulatedPackage(source: string): boolean {
        return (
            REACT_SOURCE.test(source) ||
            STYLED_SOURCE.test(source) ||
            CREATE_SVG_ICON_SOURCE.test(source) ||
            source.startsWith("@mui/") ||
            source.startsWith("@emotion/") ||
            source.endsWith("interopRequireDefault")
        );
    }

    /** Binding of an emulated package (react, MUI...), or `undefined` for project modules. */
    private packageBinding(source: string, imported: string): unknown {
        if (!this.isEmulatedPackage(source)) return undefined;
        if (imported === "*") return this.moduleNamespace(source);
        if (SVG_ICON_SOURCE.test(source))
            return imported === "default" ? SVG_ICON : UNKNOWN;
        if (CREATE_SVG_ICON_SOURCE.test(source) && imported === "default")
            return this.createSvgIcon;
        if (REACT_SOURCE.test(source)) {
            if (imported === "default") return this.react;
            return Object.hasOwn(this.react, imported) ? this.react[imported] : UNKNOWN;
        }
        if (
            imported === "createSvgIcon" &&
            (MUI_BARREL_SOURCE.test(source) || source.startsWith("@mui/"))
        ) {
            return this.createSvgIcon;
        }
        if (imported === "SvgIcon" && MUI_BARREL_SOURCE.test(source)) return SVG_ICON;
        if (
            STYLED_SOURCE.test(source) &&
            (imported === "styled" || imported === "default")
        )
            return this.styled;
        if (
            MUI_STYLES_SOURCE.test(source) &&
            Object.hasOwn(this.colorHelpers, imported)
        ) {
            return this.colorHelpers[imported];
        }
        if (MUI_STYLES_SOURCE.test(source) && imported === "useTheme")
            return this.useTheme;
        return UNKNOWN;
    }

    /** Namespace object used by `import * as X` and CommonJS `require()`. */
    private moduleNamespace(source: string): unknown {
        if (REACT_SOURCE.test(source))
            return {...this.react, default: this.react, __esModule: true};
        if (source.endsWith("interopRequireDefault")) {
            const interop = new Builtin("interopRequireDefault", ([value]) =>
                isPlainObject(value) && value.__esModule ? value : {default: value},
            );
            return {default: interop, __esModule: true};
        }
        const namespace: Record<string, unknown> = {__esModule: true};
        namespace.default = this.packageBinding(source, "default");
        for (const name of [
            "SvgIcon",
            "createSvgIcon",
            "styled",
            "alpha",
            "darken",
            "lighten",
            "useTheme",
        ]) {
            const value = this.packageBinding(source, name);
            if (value !== UNKNOWN) namespace[name] = value;
        }
        return namespace;
    }

    private resolveMuiComponent(icon: string): IconComponent | undefined {
        if (this.muiCache.has(icon)) return this.muiCache.get(icon);
        let component: IconComponent | undefined;
        const code = this.options.resolveMuiIcon?.(icon);
        if (code) {
            try {
                const ast = parse(code, {
                    sourceType: "unambiguous",
                    errorRecovery: true,
                    plugins: ["jsx"],
                });
                const extractor = new FileExtractor(ast, {
                    fileName: `${icon}.js`,
                    includeMuiImports: false,
                });
                component = extractor.firstIconComponent();
            } catch {
                component = undefined;
            }
        }
        this.muiCache.set(icon, component);
        return component;
    }

    /** Evaluates the first `createSvgIcon(...)` call of the module (used for MUI icon modules). */
    firstIconComponent(): IconComponent | undefined {
        this.declareModule();
        const candidate = this.findCandidates().find(
            (item) => item.kind === "createSvgIcon",
        );
        if (!candidate) return undefined;
        const value = this.interpreter.evaluate(candidate.node, this.moduleScope);
        return value instanceof IconComponent ? value : undefined;
    }

    // ---------------------------------------------------------------- candidates

    private findCandidates(): Candidate[] {
        const candidates: Candidate[] = [];
        const domFunctions = new Set<t.Node>();
        const visit = (node: t.Node): void => {
            if (node.type === "CallExpression" && this.isCreateSvgIconCall(node)) {
                candidates.push({kind: "createSvgIcon", node});
                return;
            }
            if (node.type === "JSXElement") {
                const name = node.openingElement.name;
                if (name.type === "JSXIdentifier" && name.name === "svg") {
                    candidates.push({kind: "svg", node});
                    return;
                }
                if (
                    (name.type === "JSXIdentifier" && this.svgIconNames.has(name.name)) ||
                    (name.type === "JSXMemberExpression" &&
                        name.property.name === "SvgIcon")
                ) {
                    candidates.push({kind: "SvgIcon", node});
                    return;
                }
            }
            if (node.type === "CallExpression" && isSvgDomCreation(node)) {
                const fn = this.ancestors(node)
                    .reverse()
                    .find((ancestor): ancestor is FunctionNode => isFunction(ancestor));
                if (fn && !domFunctions.has(fn)) {
                    domFunctions.add(fn);
                    candidates.push({kind: "dom", node: fn});
                }
            }
            forEachChild(node, visit);
        };
        visit(this.ast.program);
        return candidates.sort((a, b) => (a.node.start ?? 0) - (b.node.start ?? 0));
    }

    private isCreateSvgIconCall(node: t.CallExpression): boolean {
        let callee: t.Node = node.callee;
        if (callee.type === "SequenceExpression")
            callee = callee.expressions[callee.expressions.length - 1];
        if (callee.type === "Identifier") {
            if (/createSvgIcon/i.test(callee.name)) return true;
            // Looking up a project import would load its module just to compare it.
            if (this.projectImports.has(callee.name)) return false;
            return this.moduleScope.lookup(callee.name) === this.createSvgIcon;
        }
        if (callee.type === "MemberExpression") {
            if (
                callee.property.type === "Identifier" &&
                callee.property.name === "createSvgIcon"
            )
                return true;
            return (
                callee.object.type === "Identifier" &&
                /createSvgIcon/i.test(callee.object.name)
            );
        }
        return false;
    }

    // ------------------------------------------------------------------ building

    private buildIcon(
        candidate: Candidate,
        nextId: (kind: IconKind, name: string) => string,
    ): ExtractedIcon {
        const name = this.nameFor(candidate);
        const id = nextId(candidate.kind, name);
        const location = candidate.node.loc?.start;
        const icon: ExtractedIcon = {
            id,
            name,
            kind: candidate.kind,
            line: location?.line ?? 1,
            column: (location?.column ?? 0) + 1,
            warnings: [],
            controls: [],
        };
        const interpreter = this.interpreter;
        try {
            interpreter.resetCounters();
            const overrides = this.options.overrides?.[id] ?? {};
            const scope = this.replayScope(candidate.node, overrides, icon.controls);
            interpreter.resetCounters();
            let value: unknown;
            if (candidate.kind === "dom") {
                const fn = candidate.node as FunctionNode;
                value = interpreter.callClosure(new Closure(fn, scope), []);
            } else {
                value = interpreter.evaluate(candidate.node, scope);
            }
            const rendered = renderSvg(value);
            if (!rendered) {
                icon.error = "Could not resolve the SVG of this icon.";
                return icon;
            }
            icon.svg = rendered.svg;
            icon.color = rendered.color;
            const omitted = rendered.omitted + interpreter.unresolved;
            if (omitted > 0) {
                icon.warnings.push(
                    `${omitted} dynamic value${omitted > 1 ? "s" : ""} could not be resolved and ${omitted > 1 ? "were" : "was"} omitted.`,
                );
            }
            if (!rendered.drawable) icon.warnings.push("No drawable shapes were found.");
            else if (!rendered.painted) {
                icon.warnings.push(
                    'Nothing is painted: every shape ends up with fill="none" and no stroke.',
                );
            }
        } catch (error) {
            icon.error =
                error instanceof BudgetExceeded
                    ? "The icon is too complex to evaluate statically."
                    : `Could not evaluate this icon: ${(error as Error).message}`;
        }
        return icon;
    }

    private buildMuiIcon(
        item: {local: string; icon: string; source: string; node: t.Node},
        nextId: (kind: IconKind, name: string) => string,
    ): ExtractedIcon {
        const location = item.node.loc?.start;
        const icon: ExtractedIcon = {
            id: nextId("mui", item.local),
            name: item.local,
            kind: "mui",
            line: location?.line ?? 1,
            column: (location?.column ?? 0) + 1,
            warnings: [],
            controls: [],
            source: item.source,
        };
        const component = this.resolveMuiComponent(item.icon);
        const rendered = component ? renderSvg(component) : undefined;
        if (!rendered) {
            icon.error = `Could not find ${item.source} in node_modules.`;
            return icon;
        }
        icon.svg = rendered.svg;
        return icon;
    }

    /**
     * Rebuilds the lexical scope of `target`: binds the enclosing component props (defaults +
     * overrides) and replays the declarations that precede it (hooks, local constants...).
     */
    private replayScope(
        target: t.Node,
        overrides: Record<string, unknown>,
        controls: IconControl[],
    ): Scope {
        const interpreter = this.interpreter;
        const path = this.ancestors(target);
        let scope = this.moduleScope;
        let componentBound = false;
        for (let index = 0; index < path.length; index++) {
            const current = path[index];
            const next = path[index + 1] ?? target;
            try {
                if (
                    isFunction(current) &&
                    (next === current.body || current.params.includes(next as never))
                ) {
                    scope = new Scope(scope);
                    if (!componentBound) {
                        componentBound = true;
                        controls.push(...collectControls(current));
                        interpreter.bindParams(current, [{...overrides}, UNKNOWN], scope);
                    } else {
                        interpreter.bindParams(
                            current,
                            current.params.map(() => UNKNOWN),
                            scope,
                        );
                    }
                    if (current.type === "FunctionExpression" && current.id) {
                        scope.declare(current.id.name, new Closure(current, scope));
                    }
                } else if (
                    current.type === "BlockStatement" ||
                    current.type === "SwitchCase"
                ) {
                    const statements =
                        current.type === "BlockStatement"
                            ? current.body
                            : current.consequent;
                    const parent = path[index - 1];
                    if (!(parent && isFunction(parent) && parent.body === current))
                        scope = new Scope(scope);
                    interpreter.hoist(statements, scope);
                    for (const statement of statements) {
                        if (statement === next) break;
                        if (
                            statement.type === "VariableDeclaration" ||
                            statement.type === "ExpressionStatement"
                        ) {
                            this.safeExec(statement, scope);
                        }
                    }
                } else if (
                    (current.type === "ForOfStatement" ||
                        current.type === "ForInStatement") &&
                    next === current.body
                ) {
                    scope = new Scope(scope);
                    const left = current.left;
                    const pattern =
                        left.type === "VariableDeclaration"
                            ? left.declarations[0].id
                            : left;
                    interpreter.bindPattern(pattern, UNKNOWN, scope, "declare");
                } else if (
                    current.type === "CatchClause" &&
                    next === current.body &&
                    current.param
                ) {
                    scope = new Scope(scope);
                    interpreter.bindPattern(current.param, UNKNOWN, scope, "declare");
                }
            } catch (error) {
                if (error instanceof BudgetExceeded) break;
            }
        }
        return scope;
    }

    private safeExec(statement: t.Statement, scope: Scope): void {
        try {
            this.interpreter.exec(statement, scope);
        } catch (error) {
            if (error instanceof BudgetExceeded) throw error;
            if (statement.type === "VariableDeclaration") {
                for (const declarator of statement.declarations) {
                    for (const name of patternNames(declarator.id))
                        scope.declare(name, UNKNOWN);
                }
            }
        }
    }

    private nameFor(candidate: Candidate): string {
        if (candidate.kind === "createSvgIcon") {
            const call = candidate.node as t.CallExpression;
            const label = call.arguments[1];
            if (label?.type === "StringLiteral" && label.value) {
                const declared = this.declaredName(candidate.node);
                return declared && declared !== label.value ? declared : label.value;
            }
        }
        let attribute: string | undefined;
        let node: t.Node = candidate.node;
        if (candidate.kind === "dom" && node.type === "FunctionDeclaration" && node.id)
            return node.id.name;
        let parent = this.parents.get(node);
        while (parent) {
            const name = this.nodeName(parent, node);
            if (name) return attribute ? `${name} › ${attribute}` : name;
            if (
                parent.type === "JSXAttribute" &&
                !attribute &&
                parent.name.type === "JSXIdentifier"
            ) {
                attribute = parent.name.name;
            }
            node = parent;
            parent = this.parents.get(node);
        }
        const base = path.basename(this.options.fileName).replace(/\.[^.]+$/, "");
        return attribute ? `${base} › ${attribute}` : base;
    }

    private declaredName(node: t.Node): string | undefined {
        let child = node;
        let parent = this.parents.get(node);
        while (parent) {
            const name = this.nodeName(parent, child);
            if (name) return name;
            child = parent;
            parent = this.parents.get(parent);
        }
        return undefined;
    }

    private nodeName(parent: t.Node, child: t.Node): string | undefined {
        switch (parent.type) {
            case "VariableDeclarator":
                return parent.id.type === "Identifier" && parent.init === child
                    ? parent.id.name
                    : undefined;
            case "FunctionDeclaration":
            case "FunctionExpression":
                return parent.id?.name;
            case "ExportDefaultDeclaration":
                return path.basename(this.options.fileName).replace(/\.[^.]+$/, "");
            case "ObjectProperty":
            case "ObjectMethod":
            case "ClassMethod":
            case "ClassProperty":
                if (parent.computed) return undefined;
                if (parent.key.type === "Identifier") return parent.key.name;
                if (parent.key.type === "StringLiteral") return parent.key.value;
                return undefined;
            case "AssignmentExpression":
                if (parent.left.type === "Identifier") return parent.left.name;
                if (
                    parent.left.type === "MemberExpression" &&
                    parent.left.property.type === "Identifier"
                ) {
                    return parent.left.property.name === "default"
                        ? undefined
                        : parent.left.property.name;
                }
                return undefined;
            default:
                return undefined;
        }
    }
}

/** Primitive-defaulted destructured props (`({active = false, color = "#000"})`) become controls. */
function collectControls(fn: FunctionNode): IconControl[] {
    const controls: IconControl[] = [];
    const first = fn.params[0];
    if (!first) return controls;
    const addFromPattern = (pattern: t.ObjectPattern) => {
        for (const property of pattern.properties) {
            if (property.type !== "ObjectProperty" || property.computed) continue;
            if (property.key.type !== "Identifier") continue;
            // `color` without a default is still worth a control: icons often derive their
            // colors from it (e.g. a `useThemeColor(color)` hook).
            if (property.key.name === "color" && property.value.type === "Identifier") {
                controls.push({name: "color", type: "color", defaultValue: ""});
                continue;
            }
            if (property.value.type !== "AssignmentPattern") continue;
            const defaultValue = literalValue(property.value.right);
            if (defaultValue === undefined) continue;
            controls.push({
                name: property.key.name,
                type: controlType(defaultValue),
                defaultValue,
            });
        }
    };
    const param = first.type === "AssignmentPattern" ? first.left : first;
    if (param.type === "ObjectPattern") addFromPattern(param);
    if (param.type === "Identifier" && fn.body.type === "BlockStatement") {
        for (const statement of fn.body.body) {
            if (statement.type !== "VariableDeclaration") continue;
            for (const declarator of statement.declarations) {
                if (
                    declarator.id.type === "ObjectPattern" &&
                    declarator.init?.type === "Identifier" &&
                    declarator.init.name === param.name
                ) {
                    addFromPattern(declarator.id);
                }
            }
        }
    }
    return controls;
}

function literalValue(node: t.Node): string | number | boolean | undefined {
    if (
        node.type === "StringLiteral" ||
        node.type === "NumericLiteral" ||
        node.type === "BooleanLiteral"
    ) {
        return node.value;
    }
    if (
        node.type === "UnaryExpression" &&
        node.operator === "-" &&
        node.argument.type === "NumericLiteral"
    ) {
        return -node.argument.value;
    }
    if (node.type === "TemplateLiteral" && node.expressions.length === 0)
        return node.quasis[0].value.cooked ?? "";
    return undefined;
}

function controlType(value: string | number | boolean): ControlType {
    if (typeof value === "boolean") return "boolean";
    if (typeof value === "number") return "number";
    return COLOR_VALUE.test(value.trim()) ? "color" : "string";
}

function isSvgDomCreation(node: t.CallExpression): boolean {
    const callee = node.callee;
    if (callee.type !== "MemberExpression" || callee.property.type !== "Identifier")
        return false;
    const method = callee.property.name;
    const tagArgument =
        method === "createElementNS"
            ? node.arguments[1]
            : method === "createElement"
              ? node.arguments[0]
              : undefined;
    return (
        tagArgument?.type === "StringLiteral" && tagArgument.value.toLowerCase() === "svg"
    );
}

function isFunction(node: t.Node): node is FunctionNode {
    return (
        node.type === "FunctionDeclaration" ||
        node.type === "FunctionExpression" ||
        node.type === "ArrowFunctionExpression" ||
        node.type === "ObjectMethod"
    );
}

function isNode(value: unknown): value is t.Node {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as {type?: unknown}).type === "string"
    );
}

function forEachChild(node: t.Node, fn: (child: t.Node) => void): void {
    for (const key of Object.keys(node)) {
        if (SKIP_KEYS.has(key)) continue;
        const value = (node as unknown as Record<string, unknown>)[key];
        if (Array.isArray(value)) {
            for (const item of value) if (isNode(item)) fn(item);
        } else if (isNode(value)) fn(value);
    }
}

function patternNames(pattern: t.Node): string[] {
    switch (pattern.type) {
        case "Identifier":
            return [pattern.name];
        case "AssignmentPattern":
            return patternNames(pattern.left);
        case "RestElement":
            return patternNames(pattern.argument);
        case "ObjectPattern":
            return pattern.properties.flatMap((property) =>
                property.type === "RestElement"
                    ? patternNames(property.argument)
                    : patternNames(property.value),
            );
        case "ArrayPattern":
            return pattern.elements.flatMap((element) =>
                element ? patternNames(element) : [],
            );
        default:
            return [];
    }
}
