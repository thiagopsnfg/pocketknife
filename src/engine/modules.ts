import * as path from "node:path";
import {parse, type ParserPlugin} from "@babel/parser";
import type * as t from "@babel/types";
import {Scope} from "./scope";
import {Closure, UNKNOWN} from "./values";
import {type Interpreter, unwrapExport} from "./interpreter";

export interface ModuleHost {
    /** Source of a file (open editors should win over the disk). */
    readFile(file: string): string | undefined;
    resolve(source: string, fromFile: string): string | undefined;
}

/**
 * Bindings of packages the evaluator emulates (react, MUI...): returns `undefined` when `source`
 * is not one of them, so the import is loaded from the project files instead.
 */
export type PackageBindings = (source: string, imported: string) => unknown;

export interface SourceLocation {
    file: string;
    line: number;
    column: number;
}

type Thunk = () => unknown;

export function parserPlugins(fileName: string): ParserPlugin[] {
    const extension = path.extname(fileName).toLowerCase();
    if (extension === ".ts" || extension === ".mts" || extension === ".cts")
        return ["typescript"];
    if (extension === ".tsx") return ["typescript", "jsx"];
    return ["jsx"];
}

export function parseModule(code: string, fileName: string): t.File {
    return parse(code, {
        sourceType: "unambiguous",
        errorRecovery: true,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowImportExportEverywhere: true,
        plugins: parserPlugins(fileName),
    });
}

/** A statically evaluated ES module. Bindings and exports are evaluated lazily, on first use. */
export class ModuleRecord {
    readonly scope: Scope;
    private readonly exportThunks = new Map<string, Thunk>();
    private readonly exportCache = new Map<string, unknown>();
    private readonly starSources: string[] = [];
    private locations?: Map<string, SourceLocation>;

    constructor(
        readonly file: string,
        readonly ast: t.File,
        private readonly loader: ModuleLoader,
    ) {
        this.scope = new Scope(loader.interpreter.globals);
    }

    /** Declares bindings, then runs top-level side effects (e.g. `String.prototype.x = ...`). */
    initialize(): void {
        const interpreter = this.loader.interpreter;
        const body = this.ast.program.body;
        for (const statement of body) this.declare(statement);
        for (const statement of body) {
            if (
                statement.type !== "ExpressionStatement" &&
                statement.type !== "IfStatement"
            )
                continue;
            try {
                interpreter.isolated(() => interpreter.exec(statement, this.scope));
            } catch {
                // Side effects that cannot be evaluated are ignored.
            }
        }
    }

    getExport(name: string): unknown {
        if (this.exportCache.has(name)) return this.exportCache.get(name);
        const thunk = this.exportThunks.get(name);
        let value: unknown = UNKNOWN;
        if (thunk) {
            value = this.loader.interpreter.isolated(() => {
                try {
                    return thunk();
                } catch {
                    return UNKNOWN;
                }
            });
        } else if (name !== "default") {
            for (const source of this.starSources) {
                const record = this.loader.loadFrom(source, this.file);
                if (record?.hasExport(name)) {
                    value = record.getExport(name);
                    break;
                }
            }
        }
        this.exportCache.set(name, value);
        return value;
    }

    hasExport(name: string): boolean {
        if (this.exportThunks.has(name)) return true;
        if (name === "default") return false;
        return this.starSources.some((source) =>
            this.loader.loadFrom(source, this.file)?.hasExport(name),
        );
    }

    exportNames(): string[] {
        return [...this.exportThunks.keys()];
    }

    /** Location of an object property (e.g. a translation key) declared in this module. */
    propertyLocation(key: string): SourceLocation | undefined {
        if (!this.locations) this.locations = this.indexProperties();
        return this.locations.get(key);
    }

    private indexProperties(): Map<string, SourceLocation> {
        const out = new Map<string, SourceLocation>();
        const add = (object: t.ObjectExpression) => {
            for (const property of object.properties) {
                if (
                    property.type !== "ObjectProperty" &&
                    property.type !== "ObjectMethod"
                )
                    continue;
                if (property.computed) continue;
                const key =
                    property.key.type === "Identifier"
                        ? property.key.name
                        : property.key.type === "StringLiteral"
                          ? property.key.value
                          : undefined;
                const loc = property.key.loc?.start;
                if (key !== undefined && loc && !out.has(key)) {
                    out.set(key, {
                        file: this.file,
                        line: loc.line,
                        column: loc.column + 1,
                    });
                }
            }
        };
        const objects: t.ObjectExpression[] = [];
        const visit = (node: unknown): void => {
            if (!node || typeof node !== "object") return;
            if (Array.isArray(node)) {
                for (const item of node) visit(item);
                return;
            }
            const typed = node as t.Node;
            if (typeof typed.type !== "string") return;
            if (typed.type === "ObjectExpression") objects.push(typed);
            for (const [key, value] of Object.entries(typed)) {
                if (key === "loc" || key.endsWith("Comments") || key === "extra")
                    continue;
                if (value && typeof value === "object") visit(value);
            }
        };
        // The default export wins over helper objects that may share key names.
        const defaultExport = this.ast.program.body.find(
            (statement): statement is t.ExportDefaultDeclaration =>
                statement.type === "ExportDefaultDeclaration",
        );
        if (defaultExport?.declaration.type === "ObjectExpression")
            add(defaultExport.declaration);
        visit(this.ast.program);
        for (const object of objects) add(object);
        return out;
    }

    private declare(statement: t.Statement): void {
        const interpreter = this.loader.interpreter;
        const scope = this.scope;
        switch (statement.type) {
            case "ImportDeclaration": {
                if (statement.importKind === "type") return;
                const source = statement.source.value;
                for (const specifier of statement.specifiers) {
                    if (
                        specifier.type === "ImportSpecifier" &&
                        specifier.importKind === "type"
                    )
                        continue;
                    const imported =
                        specifier.type === "ImportDefaultSpecifier"
                            ? "default"
                            : specifier.type === "ImportNamespaceSpecifier"
                              ? "*"
                              : specifier.imported.type === "Identifier"
                                ? specifier.imported.name
                                : specifier.imported.value;
                    scope.declareLazy(specifier.local.name, () =>
                        this.loader.importBinding(source, imported, this.file),
                    );
                }
                return;
            }
            case "ExportAllDeclaration":
                this.starSources.push(statement.source.value);
                return;
            case "ExportNamedDeclaration":
                if (statement.source) {
                    const source = statement.source.value;
                    for (const specifier of statement.specifiers) {
                        if (specifier.type === "ExportSpecifier") {
                            const local = specifier.local.name;
                            this.exportThunks.set(exportedName(specifier.exported), () =>
                                this.loader.importBinding(source, local, this.file),
                            );
                        } else if (specifier.type === "ExportNamespaceSpecifier") {
                            this.exportThunks.set(exportedName(specifier.exported), () =>
                                this.loader.importBinding(source, "*", this.file),
                            );
                        }
                    }
                    return;
                }
                for (const specifier of statement.specifiers) {
                    if (specifier.type !== "ExportSpecifier") continue;
                    const local = specifier.local.name;
                    this.exportThunks.set(exportedName(specifier.exported), () =>
                        scope.lookup(local),
                    );
                }
                if (statement.declaration) {
                    this.declare(statement.declaration as t.Statement);
                    for (const name of declarationNames(statement.declaration)) {
                        this.exportThunks.set(name, () => scope.lookup(name));
                    }
                }
                return;
            case "ExportDefaultDeclaration": {
                const declaration = statement.declaration;
                if (
                    (declaration.type === "FunctionDeclaration" ||
                        declaration.type === "ClassDeclaration") &&
                    declaration.id
                ) {
                    const name = declaration.id.name;
                    this.declare(declaration as t.Statement);
                    this.exportThunks.set("default", () => scope.lookup(name));
                } else if (declaration.type === "FunctionDeclaration") {
                    this.exportThunks.set(
                        "default",
                        () => new Closure(declaration, scope),
                    );
                } else {
                    this.exportThunks.set("default", () =>
                        interpreter.evaluate(declaration as t.Expression, scope),
                    );
                }
                return;
            }
            case "FunctionDeclaration":
                if (statement.id) {
                    scope.declare(
                        statement.id.name,
                        new Closure(statement, scope, statement.id.name),
                    );
                }
                return;
            case "ClassDeclaration":
                if (statement.id) scope.declare(statement.id.name, UNKNOWN);
                return;
            case "VariableDeclaration":
                for (const declarator of statement.declarations)
                    this.declareLazyDeclarator(declarator);
                return;
            default: {
                const declaration = unwrapExport(statement);
                if (declaration && declaration !== statement)
                    this.declare(declaration as t.Statement);
            }
        }
    }

    private declareLazyDeclarator(declarator: t.VariableDeclarator): void {
        const interpreter = this.loader.interpreter;
        const scope = this.scope;
        if (declarator.id.type === "Identifier") {
            scope.declareLazy(declarator.id.name, () =>
                interpreter.isolated(() => interpreter.evaluate(declarator.init, scope)),
            );
            return;
        }
        let resolved: Scope | undefined;
        const resolve = () => {
            if (!resolved) {
                resolved = new Scope();
                const target = resolved;
                interpreter.isolated(() => {
                    const value = interpreter.evaluate(declarator.init, scope);
                    interpreter.bindPattern(declarator.id, value, target, "declare");
                });
            }
            return resolved;
        };
        for (const name of patternNames(declarator.id)) {
            scope.declareLazy(name, () => resolve().lookup(name));
        }
    }
}

/** Loads and caches statically evaluated modules of a project. */
export class ModuleLoader {
    private readonly records = new Map<string, ModuleRecord | undefined>();
    private readonly imports = new Map<string, Set<string>>();

    constructor(
        readonly interpreter: Interpreter,
        private readonly host: ModuleHost,
        private readonly packages?: PackageBindings,
    ) {}

    load(file: string): ModuleRecord | undefined {
        if (this.records.has(file)) return this.records.get(file);
        // Registered before initialization so circular imports resolve to the same record.
        this.records.set(file, undefined);
        const code = this.host.readFile(file);
        if (code === undefined) return undefined;
        let ast: t.File;
        try {
            ast = parseModule(code, file);
        } catch {
            return undefined;
        }
        const record = new ModuleRecord(file, ast, this);
        this.records.set(file, record);
        record.initialize();
        return record;
    }

    loadFrom(source: string, fromFile: string): ModuleRecord | undefined {
        const file = this.host.resolve(source, fromFile);
        if (!file) return undefined;
        const edges = this.imports.get(fromFile) ?? new Set<string>();
        edges.add(file);
        this.imports.set(fromFile, edges);
        return this.load(file);
    }

    /** Loaded modules imported by `file`, transitively, closest first. */
    importsOf(file: string): string[] {
        const out: string[] = [];
        const queue = [...(this.imports.get(file) ?? [])];
        while (queue.length) {
            const next = queue.shift() as string;
            if (out.includes(next) || next === file) continue;
            out.push(next);
            queue.push(...(this.imports.get(next) ?? []));
        }
        return out;
    }

    importBinding(source: string, imported: string, fromFile: string): unknown {
        const emulated = this.packages?.(source, imported);
        if (emulated !== undefined) return emulated;
        const record = this.loadFrom(source, fromFile);
        if (!record) return UNKNOWN;
        if (imported === "*") {
            const namespace: Record<string, unknown> = {};
            for (const name of record.exportNames())
                namespace[name] = record.getExport(name);
            return namespace;
        }
        return record.getExport(imported);
    }

    /** Files loaded so far (used to invalidate caches when one of them changes). */
    loadedFiles(): string[] {
        return [...this.records.keys()];
    }
}

function exportedName(node: t.Identifier | t.StringLiteral): string {
    return node.type === "Identifier" ? node.name : node.value;
}

function declarationNames(declaration: t.Declaration): string[] {
    if (declaration.type === "VariableDeclaration") {
        return declaration.declarations.flatMap((declarator) =>
            patternNames(declarator.id),
        );
    }
    if ("id" in declaration && declaration.id && declaration.id.type === "Identifier")
        return [declaration.id.name];
    return [];
}

export function patternNames(pattern: t.Node): string[] {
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
