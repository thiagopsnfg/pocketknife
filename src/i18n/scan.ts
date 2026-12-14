import type * as t from "@babel/types";
import {Scope} from "../engine/scope";
import {Interpreter} from "../engine/interpreter";
import {parseModule, patternNames} from "../engine/modules";
import {Builtin, UNKNOWN, isPlainObject} from "../engine/values";
import type {CallInput, I18nCatalog, Translation} from "./catalog";

export interface ScanOptions {
    /** Function names treated as translators (`i18n`, `props.i18n`, `i18n?.()`). */
    functions: string[];
    /** Components treated as translators (`<Translate id="key" entity="..." />`). */
    components: string[];
}

export interface I18nCall {
    kind: "call" | "component";
    /** Static key, when known. */
    key?: string;
    /** For template-literal keys (`task.${type}.title`): matching regular expression source. */
    keyPattern?: string;
    /** Offsets of the whole call / JSX element. */
    start: number;
    end: number;
    /** Offsets of the key expression (including quotes). */
    keyStart: number;
    keyEnd: number;
    /** Option expression (second argument / component attributes). */
    options?: t.Node;
    /** Synthetic object for component attributes. */
    attributes?: t.JSXAttribute[];
    hasSpread?: boolean;
}

export interface ScanResult {
    calls: I18nCall[];
    /** True when the file could not be parsed and a regex fallback was used. */
    fallback: boolean;
}

const SKIP_KEYS = new Set([
    "loc",
    "start",
    "end",
    "extra",
    "leadingComments",
    "trailingComments",
    "innerComments",
]);

/** Finds every translation call of a document. Calls are sorted by position. */
export function scanDocument(
    code: string,
    fileName: string,
    options: ScanOptions,
): ScanResult {
    const names = options.functions.map(escapeRegExp).join("|");
    const components = options.components.map(escapeRegExp).join("|");
    const quick = new RegExp(
        `\\b(?:${names || "\\u0000"})\\b|<(?:${components || "\\u0000"})\\b`,
    );
    if (!quick.test(code)) return {calls: [], fallback: false};
    let ast: t.File;
    try {
        ast = parseModule(code, fileName);
    } catch {
        return {calls: fallbackScan(code, options), fallback: true};
    }
    const calls: I18nCall[] = [];
    const functionNames = new Set(options.functions);
    const componentNames = new Set(options.components);
    const visit = (node: t.Node): void => {
        if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
            const call = callFromExpression(node, functionNames);
            if (call) calls.push(call);
        } else if (node.type === "JSXElement") {
            const call = callFromComponent(node, componentNames);
            if (call) calls.push(call);
        }
        for (const key of Object.keys(node)) {
            if (SKIP_KEYS.has(key)) continue;
            const value = (node as unknown as Record<string, unknown>)[key];
            if (Array.isArray(value)) {
                for (const item of value) if (isNode(item)) visit(item);
            } else if (isNode(value)) visit(value);
        }
    };
    visit(ast.program);
    calls.sort((a, b) => a.start - b.start);
    attachAst(calls, ast, functionNames);
    return {calls, fallback: false};
}

const astByCalls = new WeakMap<I18nCall[], {ast: t.File; functions: Set<string>}>();

function attachAst(calls: I18nCall[], ast: t.File, functions: Set<string>): void {
    astByCalls.set(calls, {ast, functions});
}

function calleeName(callee: t.Node): string | undefined {
    if (callee.type === "Identifier") return callee.name;
    if (
        (callee.type === "MemberExpression" ||
            callee.type === "OptionalMemberExpression") &&
        !callee.computed
    ) {
        return callee.property.type === "Identifier" ? callee.property.name : undefined;
    }
    return undefined;
}

function callFromExpression(
    node: t.CallExpression | t.OptionalCallExpression,
    names: Set<string>,
): I18nCall | undefined {
    const name = calleeName(node.callee);
    if (!name || !names.has(name)) return undefined;
    const keyNode = node.arguments[0];
    if (
        !keyNode ||
        keyNode.type === "SpreadElement" ||
        keyNode.type === "ArgumentPlaceholder"
    )
        return undefined;
    const key = keyOf(keyNode);
    if (!key.key && !key.pattern) return undefined;
    const options = node.arguments[1];
    return {
        kind: "call",
        key: key.key,
        keyPattern: key.pattern,
        start: node.start ?? 0,
        end: node.end ?? 0,
        keyStart: keyNode.start ?? 0,
        keyEnd: keyNode.end ?? 0,
        options: options && options.type !== "ArgumentPlaceholder" ? options : undefined,
        hasSpread:
            options?.type === "ObjectExpression" &&
            options.properties.some((p) => p.type === "SpreadElement"),
    };
}

function callFromComponent(node: t.JSXElement, names: Set<string>): I18nCall | undefined {
    const opening = node.openingElement;
    if (opening.name.type !== "JSXIdentifier" || !names.has(opening.name.name))
        return undefined;
    let keyAttribute: t.JSXAttribute | undefined;
    const attributes: t.JSXAttribute[] = [];
    let hasSpread = false;
    for (const attribute of opening.attributes) {
        if (attribute.type === "JSXSpreadAttribute") {
            hasSpread = true;
            continue;
        }
        if (attribute.name.type !== "JSXIdentifier") continue;
        if (attribute.name.name === "id") keyAttribute = attribute;
        else if (attribute.name.name !== "key") attributes.push(attribute);
    }
    const value = keyAttribute?.value;
    if (!keyAttribute || !value) return undefined;
    const keyNode =
        value.type === "JSXExpressionContainer"
            ? value.expression.type === "JSXEmptyExpression"
                ? undefined
                : value.expression
            : value;
    if (!keyNode) return undefined;
    const key = keyOf(keyNode);
    if (!key.key && !key.pattern) return undefined;
    return {
        kind: "component",
        key: key.key,
        keyPattern: key.pattern,
        start: node.start ?? 0,
        end: node.end ?? 0,
        keyStart: keyNode.start ?? 0,
        keyEnd: keyNode.end ?? 0,
        attributes,
        hasSpread,
    };
}

function keyOf(node: t.Node): {key?: string; pattern?: string} {
    if (node.type === "StringLiteral") return {key: node.value};
    if (node.type === "TemplateLiteral") {
        if (node.expressions.length === 0)
            return {key: node.quasis[0].value.cooked ?? ""};
        const pattern = node.quasis
            .map((quasi) => escapeRegExp(quasi.value.cooked ?? ""))
            .join("(.+?)");
        // Only useful when the literal parts carry part of the key (`task.${type}`).
        return node.quasis.some((quasi) => /[\w.]/.test(quasi.value.cooked ?? ""))
            ? {pattern: `^${pattern}$`}
            : {};
    }
    return {};
}

/** Regex scan used when the document cannot be parsed (e.g. mid-edit). */
function fallbackScan(code: string, options: ScanOptions): I18nCall[] {
    const names = options.functions.map(escapeRegExp).join("|");
    if (!names) return [];
    const pattern = new RegExp(
        `\\b(?:${names})\\s*\\(\\s*(["'])([\\w.:\\-/ ]+?)\\1\\s*(\\))?`,
        "g",
    );
    const calls: I18nCall[] = [];
    for (const match of code.matchAll(pattern)) {
        const start = match.index ?? 0;
        const keyStart = start + match[0].indexOf(match[1]);
        const keyEnd = keyStart + match[2].length + 2;
        calls.push({
            kind: "call",
            key: match[2],
            start,
            end: match[3] ? start + match[0].length : keyEnd,
            keyStart,
            keyEnd,
        });
    }
    return calls;
}

/**
 * Evaluates call options for one locale. Literals and nested translator calls are resolved; other
 * values (props, state...) stay unknown and become placeholders. File-level constants declared
 * once (`const entity = i18n("room")`) are resolved too.
 */
export class CallEvaluator {
    private readonly interpreter = new Interpreter();
    private readonly scope: Scope;
    private readonly memo = new Map<I18nCall, Translation>();

    constructor(
        calls: I18nCall[],
        private readonly catalog: I18nCatalog,
        private readonly locale: string,
        private readonly realm: string | undefined,
        functions: string[],
    ) {
        this.scope = new Scope(this.interpreter.globals);
        const translator = new Builtin("i18n", ([key, options]) => {
            if (typeof key !== "string") return UNKNOWN;
            const translation = this.catalog.translate(
                key,
                {value: options},
                this.locale,
                this.realm,
            );
            if (translation.status === "missing") return `{${key}?}`;
            return translation.status === "ok" ? translation.text : UNKNOWN;
        });
        const attached = astByCalls.get(calls);
        if (attached) this.declareConstants(attached.ast, new Set(functions));
        for (const name of functions) this.scope.declare(name, translator);
    }

    translate(call: I18nCall): Translation | undefined {
        if (!call.key) return undefined;
        const cached = this.memo.get(call);
        if (cached) return cached;
        const input = this.input(call);
        const translation = this.catalog.translate(
            call.key,
            input,
            this.locale,
            this.realm,
        );
        this.memo.set(call, translation);
        return translation;
    }

    /** Evaluated options of a call (for display in hovers). */
    input(call: I18nCall): CallInput {
        const interpreter = this.interpreter;
        return interpreter.isolated(() => {
            try {
                if (call.kind === "component") {
                    const value: Record<string, unknown> = {};
                    for (const attribute of call.attributes ?? []) {
                        const name = attribute.name.name as string;
                        const node = attribute.value;
                        if (!node) value[name] = true;
                        else if (node.type === "StringLiteral") value[name] = node.value;
                        else if (
                            node.type === "JSXExpressionContainer" &&
                            node.expression.type !== "JSXEmptyExpression"
                        ) {
                            value[name] = normalize(
                                interpreter.evaluate(node.expression, this.scope),
                            );
                        } else value[name] = UNKNOWN;
                    }
                    return {value, open: call.hasSpread};
                }
                if (!call.options) return {value: undefined};
                const value = normalize(interpreter.evaluate(call.options, this.scope));
                return {
                    value,
                    open:
                        call.hasSpread &&
                        hasUnknownSpread(call.options, interpreter, this.scope),
                };
            } catch {
                return {value: UNKNOWN};
            }
        });
    }

    private declareConstants(ast: t.File, functions: Set<string>): void {
        const counts = new Map<string, number>();
        const declarators: t.VariableDeclarator[] = [];
        const count = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
        const visit = (node: t.Node): void => {
            switch (node.type) {
                case "VariableDeclarator":
                    for (const name of patternNames(node.id)) count(name);
                    if (node.id.type === "Identifier" && node.init)
                        declarators.push(node);
                    break;
                case "FunctionDeclaration":
                case "FunctionExpression":
                case "ArrowFunctionExpression":
                case "ObjectMethod":
                case "ClassMethod":
                    if ("id" in node && node.id) count(node.id.name);
                    for (const param of node.params)
                        for (const name of patternNames(param)) count(name);
                    break;
                case "ImportSpecifier":
                case "ImportDefaultSpecifier":
                case "ImportNamespaceSpecifier":
                case "ClassDeclaration":
                    if ("local" in node) count(node.local.name);
                    else if (node.id) count(node.id.name);
                    break;
                case "CatchClause":
                    if (node.param)
                        for (const name of patternNames(node.param)) count(name);
                    break;
                default:
                    break;
            }
            for (const key of Object.keys(node)) {
                if (SKIP_KEYS.has(key)) continue;
                const value = (node as unknown as Record<string, unknown>)[key];
                if (Array.isArray(value)) {
                    for (const item of value) if (isNode(item)) visit(item);
                } else if (isNode(value)) visit(value);
            }
        };
        visit(ast.program);
        for (const declarator of declarators) {
            const name = (declarator.id as t.Identifier).name;
            if (counts.get(name) !== 1 || functions.has(name)) continue;
            const init = declarator.init as t.Expression;
            if (!isStaticCandidate(init)) continue;
            this.scope.declareLazy(name, () =>
                normalize(this.interpreter.evaluate(init, this.scope)),
            );
        }
    }
}

/** Initializers worth resolving: literals, translator calls, templates, ternaries and objects of those. */
function isStaticCandidate(node: t.Node): boolean {
    switch (node.type) {
        case "StringLiteral":
        case "NumericLiteral":
        case "BooleanLiteral":
        case "NullLiteral":
        case "TemplateLiteral":
        case "CallExpression":
        case "OptionalCallExpression":
        case "ObjectExpression":
        case "ArrayExpression":
        case "ConditionalExpression":
        case "LogicalExpression":
        case "BinaryExpression":
        case "UnaryExpression":
        case "MemberExpression":
            return true;
        default:
            return false;
    }
}

function hasUnknownSpread(node: t.Node, interpreter: Interpreter, scope: Scope): boolean {
    if (node.type !== "ObjectExpression") return false;
    return node.properties.some(
        (property) =>
            property.type === "SpreadElement" &&
            !isPlainObject(interpreter.evaluate(property.argument, scope)),
    );
}

/** Functions and other non-data values cannot be passed meaningfully: treat them as unknown. */
function normalize(value: unknown): unknown {
    if (value === UNKNOWN || value === undefined || value === null) return value;
    if (typeof value !== "object") return value;
    if (isPlainObject(value)) {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, normalize(item)]),
        );
    }
    if (Array.isArray(value)) return value.map(normalize);
    return UNKNOWN;
}

function isNode(value: unknown): value is t.Node {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as {type?: unknown}).type === "string"
    );
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
