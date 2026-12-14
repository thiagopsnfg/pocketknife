import type * as t from "@babel/types";
import {Scope} from "./scope";
import {
    UNKNOWN,
    Builtin,
    Closure,
    DomNode,
    FRAGMENT,
    SVG_ICON,
    ElementValue,
    Placeholder,
    isPrimitive,
    StyledFactory,
    IconComponent,
    isPlainObject,
    type ElementTag,
    type FunctionNode,
} from "./values";

const MAX_STEPS = 200_000;
const MAX_DEPTH = 48;
const MAX_REGEX_INPUT = 20_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

class BudgetExceeded extends Error {}

class ReturnSignal {
    constructor(public value: unknown) {}
}

const BREAK = Symbol("break");
const CONTINUE = Symbol("continue");
type Completion = undefined | ReturnSignal | typeof BREAK | typeof CONTINUE;

const STRING_METHODS = new Set([
    "at",
    "charAt",
    "concat",
    "endsWith",
    "includes",
    "indexOf",
    "lastIndexOf",
    "padEnd",
    "padStart",
    "repeat",
    "replace",
    "replaceAll",
    "slice",
    "split",
    "startsWith",
    "substr",
    "substring",
    "toLowerCase",
    "toString",
    "toUpperCase",
    "trim",
    "trimEnd",
    "trimStart",
]);
const NUMBER_METHODS = new Set(["toFixed", "toString", "toPrecision"]);

export class Interpreter {
    private steps = 0;
    private depth = 0;
    private idCounter = 0;
    /** Number of dynamic values that could not be resolved. */
    unresolved = 0;
    /** Number of conditions whose value was unknown (the truthy branch is assumed). */
    assumptions = 0;

    readonly globals: Scope;
    /** Methods added with `String.prototype.name = function () {...}` (e.g. `capitalize`). */
    private readonly stringExtensions = new Map<string, Closure>();

    constructor() {
        this.globals = new Scope();
        this.installGlobals();
    }

    resetCounters(): void {
        this.steps = 0;
        this.depth = 0;
        this.unresolved = 0;
        this.assumptions = 0;
    }

    /** Runs `fn` with a fresh step budget, restoring the caller's budget afterwards. */
    isolated<T>(fn: () => T): T {
        const {steps, depth} = this;
        this.steps = 0;
        this.depth = 0;
        try {
            return fn();
        } finally {
            this.steps = steps;
            this.depth = depth;
        }
    }

    // ----------------------------------------------------------------- expressions

    evaluate(node: t.Node | null | undefined, scope: Scope): unknown {
        if (!node) return undefined;
        this.tick();
        switch (node.type) {
            case "StringLiteral":
            case "NumericLiteral":
            case "BooleanLiteral":
                return node.value;
            case "NullLiteral":
                return null;
            case "RegExpLiteral":
                try {
                    return new RegExp(node.pattern, node.flags);
                } catch {
                    return UNKNOWN;
                }
            case "BigIntLiteral":
                return UNKNOWN;
            case "TemplateLiteral":
                return this.evalTemplate(node, scope);
            case "Identifier":
                return this.lookup(node.name, scope);
            case "ThisExpression":
                return scope.has("this") ? scope.lookup("this") : UNKNOWN;
            case "ParenthesizedExpression":
            case "TSAsExpression":
            case "TSSatisfiesExpression":
            case "TSNonNullExpression":
            case "TSTypeAssertion":
            case "TypeCastExpression":
                return this.evaluate(node.expression, scope);
            case "ArrayExpression":
                return this.evalArray(node, scope);
            case "ObjectExpression":
                return this.evalObject(node, scope);
            case "MemberExpression":
            case "OptionalMemberExpression":
                return this.evalMember(node, scope);
            case "CallExpression":
            case "OptionalCallExpression":
                return this.evalCall(node, scope);
            case "NewExpression":
                return UNKNOWN;
            case "ConditionalExpression": {
                const test = this.evaluate(node.test, scope);
                if (test === UNKNOWN) {
                    this.assumptions++;
                    return this.evaluate(node.consequent, scope);
                }
                return this.evaluate(test ? node.consequent : node.alternate, scope);
            }
            case "LogicalExpression":
                return this.evalLogical(node, scope);
            case "BinaryExpression":
                return this.evalBinary(node, scope);
            case "UnaryExpression":
                return this.evalUnary(node, scope);
            case "SequenceExpression": {
                let last: unknown;
                for (const expression of node.expressions)
                    last = this.evaluate(expression, scope);
                return last;
            }
            case "AssignmentExpression":
                return this.evalAssignment(node, scope);
            case "UpdateExpression":
                return this.evalUpdate(node, scope);
            case "ArrowFunctionExpression":
            case "FunctionExpression":
                return new Closure(
                    node,
                    scope,
                    node.type === "FunctionExpression" ? node.id?.name : undefined,
                );
            case "TaggedTemplateExpression": {
                const tag = this.evaluate(node.tag, scope);
                if (tag instanceof StyledFactory) return tag.component;
                return UNKNOWN;
            }
            case "JSXElement":
                return this.evalJsxElement(node, scope);
            case "JSXFragment":
                return new ElementValue(
                    FRAGMENT,
                    {},
                    this.evalJsxChildren(node.children, scope),
                );
            case "AwaitExpression":
            case "YieldExpression":
            case "ClassExpression":
            case "MetaProperty":
            case "Import":
                return UNKNOWN;
            default:
                return UNKNOWN;
        }
    }

    private evalTemplate(node: t.TemplateLiteral, scope: Scope): unknown {
        let out = "";
        for (let index = 0; index < node.quasis.length; index++) {
            out += node.quasis[index].value.cooked ?? node.quasis[index].value.raw;
            if (index < node.expressions.length) {
                const value = this.stringify(
                    this.evaluate(node.expressions[index], scope),
                );
                if (value === UNKNOWN) return UNKNOWN;
                out += value;
            }
        }
        return out;
    }

    private evalArray(node: t.ArrayExpression, scope: Scope): unknown[] {
        const out: unknown[] = [];
        for (const element of node.elements) {
            if (!element) out.push(undefined);
            else if (element.type === "SpreadElement") {
                const value = this.evaluate(element.argument, scope);
                if (Array.isArray(value)) out.push(...value);
                else if (typeof value === "string") out.push(...value);
                else out.push(UNKNOWN);
            } else out.push(this.evaluate(element, scope));
        }
        return out;
    }

    private evalObject(node: t.ObjectExpression, scope: Scope): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        for (const property of node.properties) {
            if (property.type === "SpreadElement") {
                const value = this.evaluate(property.argument, scope);
                if (isPlainObject(value)) Object.assign(out, safeCopy(value));
                continue;
            }
            const key = this.propertyKey(property.key, property.computed, scope);
            if (key === undefined || FORBIDDEN_KEYS.has(key)) continue;
            if (property.type === "ObjectMethod") {
                out[key] = new Closure(property, scope, key);
            } else {
                out[key] = this.evaluate(property.value, scope);
            }
        }
        return out;
    }

    private propertyKey(
        key: t.Node,
        computed: boolean,
        scope: Scope,
    ): string | undefined {
        if (!computed) {
            if (key.type === "Identifier") return key.name;
            if (key.type === "StringLiteral") return key.value;
            if (key.type === "NumericLiteral") return String(key.value);
            return undefined;
        }
        const value = this.evaluate(key, scope);
        return typeof value === "string" || typeof value === "number"
            ? String(value)
            : undefined;
    }

    private evalMember(
        node: t.MemberExpression | t.OptionalMemberExpression,
        scope: Scope,
    ): unknown {
        const object = this.evaluate(node.object, scope);
        if ((object === null || object === undefined) && node.optional) return undefined;
        if (node.computed && (isPlainObject(object) || Array.isArray(object))) {
            const computed = this.evaluate(node.property, scope);
            // `{single: "…", multi: "…"}[type]` with a runtime `type` previews as `{type}`.
            if (computed instanceof Placeholder) return computed;
            if (typeof computed !== "string" && typeof computed !== "number")
                return UNKNOWN;
            return this.getProperty(object, String(computed));
        }
        const key = this.propertyKey(node.property, node.computed, scope);
        if (key === undefined) return UNKNOWN;
        return this.getProperty(object, key);
    }

    getProperty(object: unknown, key: string): unknown {
        if (object === UNKNOWN || object === null || object === undefined) return UNKNOWN;
        if (FORBIDDEN_KEYS.has(key)) return UNKNOWN;
        if (object instanceof Placeholder) {
            // String methods keep the placeholder (`entity.toLowerCase()` -> `{entity}`).
            if (STRING_METHODS.has(key)) return new Builtin(key, () => object);
            return key === "length" ? UNKNOWN : new Placeholder(`${object.name}.${key}`);
        }
        if (typeof object === "string") {
            if (key === "length") return object.length;
            if (/^\d+$/.test(key)) return object[Number(key)];
            if (STRING_METHODS.has(key)) return this.stringMethod(object, key);
            const extension = this.stringExtensions.get(key);
            if (extension) {
                return new Builtin(key, (args) =>
                    this.callClosure(extension, args, object),
                );
            }
            return UNKNOWN;
        }
        if (typeof object === "number") {
            if (NUMBER_METHODS.has(key)) {
                return new Builtin(key, (args) => {
                    if (!args.every(isPrimitive)) return UNKNOWN;
                    try {
                        return (
                            Number.prototype as unknown as Record<
                                string,
                                (...a: unknown[]) => unknown
                            >
                        )[key].apply(object, args);
                    } catch {
                        return UNKNOWN;
                    }
                });
            }
            return UNKNOWN;
        }
        if (Array.isArray(object)) return this.arrayMember(object, key);
        if (object instanceof Builtin) {
            return Object.hasOwn(object.statics, key) ? object.statics[key] : undefined;
        }
        if (object instanceof DomNode) return this.domMember(object, key);
        if (object instanceof ElementValue) {
            if (key === "props") return {...object.props, children: object.children};
            if (key === "type")
                return typeof object.tag === "string" ? object.tag : UNKNOWN;
            return UNKNOWN;
        }
        if (isPlainObject(object)) {
            return Object.hasOwn(object, key) ? object[key] : undefined;
        }
        return UNKNOWN;
    }

    private stringMethod(value: string, key: string): Builtin {
        return new Builtin(key, (args) => {
            if (!args.every((arg) => isPrimitive(arg) || arg instanceof RegExp))
                return UNKNOWN;
            if (
                args.some((arg) => arg instanceof RegExp) &&
                value.length > MAX_REGEX_INPUT
            )
                return UNKNOWN;
            try {
                return (
                    String.prototype as unknown as Record<
                        string,
                        (...a: unknown[]) => unknown
                    >
                )[key].apply(value, args);
            } catch {
                return UNKNOWN;
            }
        });
    }

    private arrayMember(array: unknown[], key: string): unknown {
        if (key === "length") return array.length;
        if (/^\d+$/.test(key)) return array[Number(key)];
        const call = (fn: unknown, ...args: unknown[]) => this.callValue(fn, args);
        const methods: Record<string, (args: unknown[]) => unknown> = {
            map: ([fn]) => array.map((item, index) => call(fn, item, index, array)),
            filter: ([fn]) =>
                array.filter((item, index) => truthy(call(fn, item, index, array))),
            forEach: ([fn]) => {
                array.forEach((item, index) => {
                    call(fn, item, index, array);
                });
                return undefined;
            },
            find: ([fn]) =>
                array.find((item, index) => truthy(call(fn, item, index, array))),
            some: ([fn]) =>
                array.some((item, index) => truthy(call(fn, item, index, array))),
            every: ([fn]) =>
                array.every((item, index) => truthy(call(fn, item, index, array))),
            reduce: (args) =>
                args.length > 1
                    ? array.reduce(
                          (acc, item, index) => call(args[0], acc, item, index, array),
                          args[1],
                      )
                    : array.reduce((acc, item, index) =>
                          call(args[0], acc, item, index, array),
                      ),
            flatMap: ([fn]) =>
                array.flatMap((item, index) => call(fn, item, index, array)),
            join: ([separator]) =>
                array.some((item) => !isPrimitive(item))
                    ? UNKNOWN
                    : array.join(separator === undefined ? "," : String(separator)),
            concat: (args) => array.concat(...args),
            slice: ([start, end]) => array.slice(start as number, end as number),
            includes: ([value]) => array.includes(value),
            indexOf: ([value]) => array.indexOf(value),
            flat: () => array.flat(),
            reverse: () => array.reverse(),
            push: (args) => array.push(...args),
            at: ([index]) => array.at(index as number),
            keys: () => array.map((_, index) => index),
            entries: () => array.map((item, index) => [index, item]),
        };
        const method = methods[key];
        return method ? new Builtin(key, (args) => method(args)) : UNKNOWN;
    }

    private domMember(node: DomNode, key: string): unknown {
        switch (key) {
            case "setAttribute":
            case "setAttributeNS":
                return new Builtin(key, (args) => {
                    const [name, value] = key === "setAttributeNS" ? args.slice(1) : args;
                    if (
                        typeof name === "string" &&
                        isPrimitive(value) &&
                        value !== undefined
                    ) {
                        node.attrs.set(name, String(value));
                    } else {
                        this.unresolved++;
                    }
                    return undefined;
                });
            case "removeAttribute":
                return new Builtin(key, ([name]) => {
                    node.attrs.delete(String(name));
                    return undefined;
                });
            case "getAttribute":
                return new Builtin(key, ([name]) => node.attrs.get(String(name)) ?? null);
            case "appendChild":
            case "append":
            case "prepend":
                return new Builtin(key, (args) => {
                    const children = args
                        .filter((child) => child instanceof DomNode || isPrimitive(child))
                        .map((child) =>
                            child instanceof DomNode ? child : String(child),
                        );
                    if (key === "prepend") node.children.unshift(...children);
                    else node.children.push(...children);
                    return args[0];
                });
            case "style":
                return node.style;
            case "tagName":
            case "nodeName":
                return node.tag;
            case "children":
            case "childNodes":
                return node.children;
            default:
                return UNKNOWN;
        }
    }

    private evalLogical(node: t.LogicalExpression, scope: Scope): unknown {
        const left = this.evaluate(node.left, scope);
        if (node.operator === "??") {
            if (left === UNKNOWN) return UNKNOWN;
            return left === null || left === undefined
                ? this.evaluate(node.right, scope)
                : left;
        }
        if (left === UNKNOWN) {
            if (node.operator === "&&") {
                this.assumptions++;
                return this.evaluate(node.right, scope);
            }
            return UNKNOWN;
        }
        if (node.operator === "&&") return left ? this.evaluate(node.right, scope) : left;
        return left ? left : this.evaluate(node.right, scope);
    }

    private evalBinary(node: t.BinaryExpression, scope: Scope): unknown {
        if (node.left.type === "PrivateName") return UNKNOWN;
        const left = this.evaluate(node.left, scope);
        const right = this.evaluate(node.right, scope);
        if (node.operator === "===")
            return left === UNKNOWN || right === UNKNOWN ? UNKNOWN : left === right;
        if (node.operator === "!==")
            return left === UNKNOWN || right === UNKNOWN ? UNKNOWN : left !== right;
        if (
            node.operator === "+" &&
            (typeof left === "string" ||
                typeof right === "string" ||
                left instanceof Placeholder ||
                right instanceof Placeholder)
        ) {
            const a = this.stringify(left);
            const b = this.stringify(right);
            return a === UNKNOWN || b === UNKNOWN
                ? UNKNOWN
                : `${a as string}${b as string}`;
        }
        if (!isPrimitive(left) || !isPrimitive(right)) return UNKNOWN;
        const a = left as never;
        const b = right as never;
        switch (node.operator) {
            case "+":
                return (a as number) + (b as number);
            case "-":
                return a - b;
            case "*":
                return a * b;
            case "/":
                return a / b;
            case "%":
                return a % b;
            case "**":
                return (a as number) ** (b as number);
            case "==":
                // biome-ignore lint/suspicious/noDoubleEquals: mirrors the evaluated source
                return a == b;
            case "!=":
                // biome-ignore lint/suspicious/noDoubleEquals: mirrors the evaluated source
                return a != b;
            case "<":
                return a < b;
            case "<=":
                return a <= b;
            case ">":
                return a > b;
            case ">=":
                return a >= b;
            case "&":
                return a & b;
            case "|":
                return a | b;
            case "^":
                return a ^ b;
            case "<<":
                return a << b;
            case ">>":
                return a >> b;
            case ">>>":
                return a >>> b;
            default:
                return UNKNOWN;
        }
    }

    /** `String(value)` as JavaScript would do it, or UNKNOWN. */
    stringify(value: unknown): unknown {
        if (value === UNKNOWN) return UNKNOWN;
        if (value instanceof Placeholder) return value.toString();
        if (isPrimitive(value)) return String(value);
        if (value instanceof RegExp) return String(value);
        if (Array.isArray(value)) {
            const items = value.map((item) =>
                item === null || item === undefined ? "" : this.stringify(item),
            );
            return items.includes(UNKNOWN) ? UNKNOWN : items.join(",");
        }
        if (isPlainObject(value) || value instanceof ElementValue)
            return "[object Object]";
        return UNKNOWN;
    }

    private evalUnary(node: t.UnaryExpression, scope: Scope): unknown {
        if (node.operator === "typeof") {
            const value = this.evaluate(node.argument, scope);
            if (value === UNKNOWN) return UNKNOWN;
            if (value instanceof Placeholder) return "string";
            if (value instanceof Closure || value instanceof Builtin) return "function";
            return typeof value;
        }
        if (node.operator === "delete") return UNKNOWN;
        const value = this.evaluate(node.argument, scope);
        if (node.operator === "void") return undefined;
        if (value === UNKNOWN) return UNKNOWN;
        switch (node.operator) {
            case "!":
                return !value;
            case "-":
                return isPrimitive(value) ? -(value as number) : UNKNOWN;
            case "+":
                return isPrimitive(value) ? +(value as number) : UNKNOWN;
            case "~":
                return isPrimitive(value) ? ~(value as number) : UNKNOWN;
            default:
                return UNKNOWN;
        }
    }

    private evalAssignment(node: t.AssignmentExpression, scope: Scope): unknown {
        let value = this.evaluate(node.right, scope);
        if (node.operator !== "=") {
            const current = this.evaluate(node.left as t.Expression, scope);
            const operator = node.operator.slice(0, -1);
            value = this.applyCompound(operator, current, value);
        }
        this.assignTo(node.left, value, scope);
        return value;
    }

    private applyCompound(operator: string, current: unknown, value: unknown): unknown {
        if (operator === "&&") return current ? value : current;
        if (operator === "||") return current ? current : value;
        if (operator === "??") return current ?? value;
        if (!isPrimitive(current) || !isPrimitive(value)) return UNKNOWN;
        const a = current as number;
        const b = value as number;
        switch (operator) {
            case "+":
                return a + b;
            case "-":
                return a - b;
            case "*":
                return a * b;
            case "/":
                return a / b;
            default:
                return UNKNOWN;
        }
    }

    private assignTo(target: t.Node, value: unknown, scope: Scope): void {
        if (target.type === "Identifier") {
            scope.assign(target.name, value);
            return;
        }
        if (target.type === "MemberExpression") {
            if (this.isStringPrototype(target.object, scope)) {
                const name = this.propertyKey(target.property, target.computed, scope);
                if (name !== undefined && value instanceof Closure) {
                    this.stringExtensions.set(name, value);
                }
                return;
            }
            const object = this.evaluate(target.object, scope);
            const key = this.propertyKey(target.property, target.computed, scope);
            if (key === undefined || FORBIDDEN_KEYS.has(key)) return;
            if (object instanceof DomNode) {
                if (key === "textContent" || key === "innerText") {
                    setNodeText(object, value);
                } else if (key === "innerHTML" && typeof value === "string") {
                    object.rawInner = value;
                } else if ((key === "id" || key === "className") && isPrimitive(value)) {
                    object.attrs.set(key === "className" ? "class" : "id", String(value));
                }
                return;
            }
            if (Array.isArray(object) && /^\d+$/.test(key)) {
                object[Number(key)] = value;
                return;
            }
            if (isPlainObject(object)) object[key] = value;
            return;
        }
        if (target.type === "ObjectPattern" || target.type === "ArrayPattern") {
            this.bindPattern(target, value, scope, "assign");
        }
    }

    private isStringPrototype(node: t.Node, scope: Scope): boolean {
        return (
            node.type === "MemberExpression" &&
            !node.computed &&
            node.property.type === "Identifier" &&
            node.property.name === "prototype" &&
            node.object.type === "Identifier" &&
            node.object.name === "String" &&
            this.lookup("String", scope) === this.globals.lookup("String")
        );
    }

    private evalUpdate(node: t.UpdateExpression, scope: Scope): unknown {
        const current = this.evaluate(node.argument, scope);
        if (typeof current !== "number") return UNKNOWN;
        const next = node.operator === "++" ? current + 1 : current - 1;
        this.assignTo(node.argument, next, scope);
        return node.prefix ? next : current;
    }

    private evalCall(
        node: t.CallExpression | t.OptionalCallExpression,
        scope: Scope,
    ): unknown {
        if (node.callee.type === "V8IntrinsicIdentifier") return UNKNOWN;
        let callee: unknown;
        let thisArg: unknown;
        if (
            node.callee.type === "MemberExpression" ||
            node.callee.type === "OptionalMemberExpression"
        ) {
            thisArg = this.evaluate(node.callee.object, scope);
            if ((thisArg === null || thisArg === undefined) && node.callee.optional)
                return undefined;
            const key = this.propertyKey(
                node.callee.property,
                node.callee.computed,
                scope,
            );
            callee = key === undefined ? UNKNOWN : this.getProperty(thisArg, key);
        } else {
            callee = this.evaluate(node.callee, scope);
        }
        if ((callee === null || callee === undefined) && node.optional) return undefined;
        const args: unknown[] = [];
        for (const argument of node.arguments) {
            if (argument.type === "SpreadElement") {
                const value = this.evaluate(argument.argument, scope);
                if (Array.isArray(value)) args.push(...value);
                else args.push(UNKNOWN);
            } else if (argument.type === "ArgumentPlaceholder") {
                args.push(UNKNOWN);
            } else {
                args.push(this.evaluate(argument, scope));
            }
        }
        return this.callValue(callee, args, thisArg);
    }

    callValue(callee: unknown, args: unknown[], thisArg?: unknown): unknown {
        this.tick();
        if (callee instanceof Builtin) return callee.fn(args, thisArg);
        if (callee instanceof Placeholder) {
            // Methods of runtime values (`type.capitalize()`) keep the value's placeholder.
            const dot = callee.name.lastIndexOf(".");
            return dot > 0 ? new Placeholder(callee.name.slice(0, dot)) : UNKNOWN;
        }
        if (callee instanceof Closure) return this.callClosure(callee, args, thisArg);
        if (callee instanceof StyledFactory) return callee.component;
        if (callee instanceof IconComponent) return this.renderComponent(callee, args[0]);
        return UNKNOWN;
    }

    callClosure(closure: Closure, args: unknown[], thisArg?: unknown): unknown {
        if (this.depth >= MAX_DEPTH) return UNKNOWN;
        this.depth++;
        try {
            const scope = new Scope(closure.scope);
            if (closure.node.type !== "ArrowFunctionExpression") {
                scope.declare("arguments", args);
                scope.declare("this", thisArg === undefined ? UNKNOWN : thisArg);
            }
            if (closure.node.type === "FunctionExpression" && closure.node.id) {
                scope.declare(closure.node.id.name, closure);
            }
            this.bindParams(closure.node, args, scope);
            const body = closure.node.body;
            if (body.type !== "BlockStatement") return this.evaluate(body, scope);
            const completion = this.execBlock(body.body, scope);
            return completion instanceof ReturnSignal ? completion.value : undefined;
        } finally {
            this.depth--;
        }
    }

    bindParams(fn: FunctionNode, args: unknown[], scope: Scope): void {
        fn.params.forEach((param, index) => {
            if (param.type === "RestElement") {
                this.bindPattern(param.argument, args.slice(index), scope, "declare");
            } else {
                this.bindPattern(param, args[index], scope, "declare");
            }
        });
    }

    bindPattern(
        pattern: t.Node,
        value: unknown,
        scope: Scope,
        mode: "declare" | "assign",
    ): void {
        switch (pattern.type) {
            case "Identifier":
                if (mode === "declare") scope.declare(pattern.name, value);
                else scope.assign(pattern.name, value);
                return;
            case "AssignmentPattern": {
                const resolved =
                    value === undefined ? this.evaluate(pattern.right, scope) : value;
                this.bindPattern(pattern.left, resolved, scope, mode);
                return;
            }
            case "ObjectPattern": {
                const used = new Set<string>();
                for (const property of pattern.properties) {
                    if (property.type === "RestElement") {
                        let rest: unknown = UNKNOWN;
                        if (isPlainObject(value)) {
                            rest = Object.fromEntries(
                                Object.entries(value).filter(([key]) => !used.has(key)),
                            );
                        }
                        this.bindPattern(property.argument, rest, scope, mode);
                        continue;
                    }
                    const key = this.propertyKey(property.key, property.computed, scope);
                    if (key !== undefined) used.add(key);
                    const propertyValue =
                        key === undefined ? UNKNOWN : this.getProperty(value, key);
                    const resolved =
                        value === undefined || value === null ? UNKNOWN : propertyValue;
                    this.bindPattern(property.value, resolved, scope, mode);
                }
                return;
            }
            case "ArrayPattern":
                pattern.elements.forEach((element, index) => {
                    if (!element) return;
                    if (element.type === "RestElement") {
                        const rest = Array.isArray(value) ? value.slice(index) : UNKNOWN;
                        this.bindPattern(element.argument, rest, scope, mode);
                        return;
                    }
                    const item = Array.isArray(value) ? value[index] : UNKNOWN;
                    this.bindPattern(element, item, scope, mode);
                });
                return;
            case "MemberExpression":
                this.assignTo(pattern, value, scope);
                return;
            default:
                return;
        }
    }

    // ------------------------------------------------------------------ statements

    /** Declares hoisted function declarations of a statement list. */
    hoist(statements: t.Statement[], scope: Scope): void {
        for (const statement of statements) {
            const declaration = unwrapExport(statement);
            if (declaration?.type === "FunctionDeclaration" && declaration.id) {
                scope.declare(
                    declaration.id.name,
                    new Closure(declaration, scope, declaration.id.name),
                );
            }
        }
    }

    execBlock(statements: t.Statement[], scope: Scope): Completion {
        this.hoist(statements, scope);
        for (const statement of statements) {
            const completion = this.exec(statement, scope);
            if (completion !== undefined) return completion;
        }
        return undefined;
    }

    exec(statement: t.Statement, scope: Scope): Completion {
        this.tick();
        switch (statement.type) {
            case "VariableDeclaration":
                for (const declarator of statement.declarations) {
                    const value = declarator.init
                        ? this.evaluate(declarator.init, scope)
                        : undefined;
                    this.bindPattern(declarator.id, value, scope, "declare");
                }
                return undefined;
            case "ExpressionStatement":
                this.evaluate(statement.expression, scope);
                return undefined;
            case "ReturnStatement":
                return new ReturnSignal(this.evaluate(statement.argument, scope));
            case "IfStatement": {
                const test = this.evaluate(statement.test, scope);
                if (test === UNKNOWN) {
                    // Early returns guarded by unknown conditions (loading states etc.) are skipped.
                    this.assumptions++;
                    return undefined;
                }
                if (test) return this.exec(statement.consequent, scope);
                return statement.alternate
                    ? this.exec(statement.alternate, scope)
                    : undefined;
            }
            case "BlockStatement":
                return this.execBlock(statement.body, new Scope(scope));
            case "ForOfStatement":
            case "ForInStatement":
                return this.execForEach(statement, scope);
            case "ForStatement":
                return this.execFor(statement, scope);
            case "WhileStatement":
                return this.execWhile(statement, scope);
            case "BreakStatement":
                return BREAK;
            case "ContinueStatement":
                return CONTINUE;
            case "TryStatement": {
                const completion = this.execBlock(statement.block.body, new Scope(scope));
                if (statement.finalizer) {
                    const finalCompletion = this.execBlock(
                        statement.finalizer.body,
                        new Scope(scope),
                    );
                    if (finalCompletion !== undefined) return finalCompletion;
                }
                return completion;
            }
            case "SwitchStatement":
                return this.execSwitch(statement, scope);
            case "ThrowStatement":
                throw new Error("throw");
            case "ExportNamedDeclaration":
            case "ExportDefaultDeclaration": {
                const declaration = unwrapExport(statement);
                if (declaration && declaration.type !== "FunctionDeclaration") {
                    return this.exec(declaration as t.Statement, scope);
                }
                return undefined;
            }
            default:
                return undefined;
        }
    }

    private execForEach(
        statement: t.ForOfStatement | t.ForInStatement,
        scope: Scope,
    ): Completion {
        const iterable = this.evaluate(statement.right, scope);
        let items: unknown[];
        if (statement.type === "ForInStatement") {
            if (isPlainObject(iterable)) items = Object.keys(iterable);
            else if (Array.isArray(iterable))
                items = iterable.map((_, index) => String(index));
            else return undefined;
        } else if (Array.isArray(iterable)) items = iterable;
        else if (typeof iterable === "string") items = [...iterable];
        else return undefined;
        for (const item of items) {
            const loopScope = new Scope(scope);
            const left = statement.left;
            if (left.type === "VariableDeclaration") {
                this.bindPattern(left.declarations[0].id, item, loopScope, "declare");
            } else {
                this.bindPattern(left, item, loopScope, "assign");
            }
            const completion = this.exec(statement.body, loopScope);
            if (completion === BREAK) break;
            if (completion instanceof ReturnSignal) return completion;
        }
        return undefined;
    }

    private execFor(statement: t.ForStatement, scope: Scope): Completion {
        const loopScope = new Scope(scope);
        if (statement.init) {
            if (statement.init.type === "VariableDeclaration")
                this.exec(statement.init, loopScope);
            else this.evaluate(statement.init, loopScope);
        }
        while (true) {
            if (statement.test) {
                const test = this.evaluate(statement.test, loopScope);
                if (test === UNKNOWN || !test) break;
            }
            const completion = this.exec(statement.body, new Scope(loopScope));
            if (completion === BREAK) break;
            if (completion instanceof ReturnSignal) return completion;
            if (statement.update) this.evaluate(statement.update, loopScope);
        }
        return undefined;
    }

    private execWhile(statement: t.WhileStatement, scope: Scope): Completion {
        while (true) {
            const test = this.evaluate(statement.test, scope);
            if (test === UNKNOWN || !test) break;
            const completion = this.exec(statement.body, new Scope(scope));
            if (completion === BREAK) break;
            if (completion instanceof ReturnSignal) return completion;
        }
        return undefined;
    }

    private execSwitch(statement: t.SwitchStatement, scope: Scope): Completion {
        const discriminant = this.evaluate(statement.discriminant, scope);
        if (discriminant === UNKNOWN) return undefined;
        let matched = false;
        const switchScope = new Scope(scope);
        for (const switchCase of statement.cases) {
            if (!matched) {
                matched =
                    !switchCase.test ||
                    this.evaluate(switchCase.test, switchScope) === discriminant;
            }
            if (!matched) continue;
            for (const consequent of switchCase.consequent) {
                const completion = this.exec(consequent, switchScope);
                if (completion === BREAK) return undefined;
                if (completion !== undefined) return completion;
            }
        }
        return undefined;
    }

    // ------------------------------------------------------------------------- JSX

    private evalJsxElement(node: t.JSXElement, scope: Scope): unknown {
        const tag = this.resolveJsxTag(node.openingElement.name, scope);
        const props: Record<string, unknown> = {};
        for (const attribute of node.openingElement.attributes) {
            if (attribute.type === "JSXSpreadAttribute") {
                const value = this.evaluate(attribute.argument, scope);
                if (isPlainObject(value)) Object.assign(props, safeCopy(value));
                continue;
            }
            const name =
                attribute.name.type === "JSXNamespacedName"
                    ? `${attribute.name.namespace.name}:${attribute.name.name.name}`
                    : attribute.name.name;
            if (FORBIDDEN_KEYS.has(name)) continue;
            const valueNode = attribute.value;
            if (!valueNode) props[name] = true;
            else if (valueNode.type === "StringLiteral") props[name] = valueNode.value;
            else if (valueNode.type === "JSXExpressionContainer") {
                if (valueNode.expression.type === "JSXEmptyExpression") continue;
                props[name] = this.evaluate(valueNode.expression, scope);
            } else props[name] = this.evaluate(valueNode, scope);
        }
        const children = this.evalJsxChildren(node.children, scope);
        return this.createElement(tag, props, children);
    }

    private resolveJsxTag(name: t.JSXOpeningElement["name"], scope: Scope): unknown {
        if (name.type === "JSXNamespacedName")
            return `${name.namespace.name}:${name.name.name}`;
        if (name.type === "JSXIdentifier") {
            if (/^[a-z]/.test(name.name) || name.name.includes("-")) return name.name;
            return this.lookup(name.name, scope);
        }
        const object = this.resolveJsxTag(name.object, scope);
        return this.getProperty(object, name.property.name);
    }

    private evalJsxChildren(children: t.JSXElement["children"], scope: Scope): unknown[] {
        const out: unknown[] = [];
        for (const child of children) {
            if (child.type === "JSXText") {
                const text = normalizeJsxText(child.value);
                if (text) out.push(text);
            } else if (child.type === "JSXExpressionContainer") {
                if (child.expression.type !== "JSXEmptyExpression") {
                    out.push(this.evaluate(child.expression, scope));
                }
            } else if (child.type === "JSXSpreadChild") {
                out.push(this.evaluate(child.expression, scope));
            } else {
                out.push(this.evaluate(child, scope));
            }
        }
        return out;
    }

    createElement(
        tag: unknown,
        props: Record<string, unknown>,
        children: unknown[],
    ): unknown {
        if (tag instanceof Closure || tag instanceof Builtin) {
            const componentProps = {...props};
            if (children.length)
                componentProps.children = children.length === 1 ? children[0] : children;
            return this.callValue(tag, [componentProps, undefined]);
        }
        if (tag instanceof StyledFactory)
            return this.createElement(tag.component, props, children);
        if (tag instanceof IconComponent)
            return this.renderComponent(tag, {...props, children});
        if (typeof tag === "string" || tag === FRAGMENT || tag === SVG_ICON) {
            return new ElementValue(tag as ElementTag, props, children);
        }
        return new ElementValue(UNKNOWN, props, children);
    }

    private renderComponent(icon: IconComponent, props: unknown): ElementValue {
        const ownProps = isPlainObject(props) ? {...props} : {};
        delete ownProps.children;
        return new ElementValue(SVG_ICON, ownProps, [icon.element]);
    }

    // ------------------------------------------------------------------- utilities

    lookup(name: string, scope: Scope): unknown {
        if (name === "undefined") return undefined;
        if (scope.has(name)) return scope.lookup(name);
        if (this.globals.has(name)) return this.globals.lookup(name);
        return UNKNOWN;
    }

    private tick(): void {
        this.steps++;
        if (this.steps > MAX_STEPS)
            throw new BudgetExceeded("Evaluation budget exceeded");
    }

    private installGlobals(): void {
        const g = this.globals;
        const builtin = (name: string, fn: (args: unknown[]) => unknown) =>
            new Builtin(name, fn);
        const numberFn =
            (fn: (...values: number[]) => number) =>
            (args: unknown[]): unknown =>
                args.every((arg) => typeof arg === "number")
                    ? fn(...(args as number[]))
                    : UNKNOWN;

        g.declare("NaN", Number.NaN);
        g.declare("Infinity", Number.POSITIVE_INFINITY);
        g.declare("Math", {
            PI: Math.PI,
            E: Math.E,
            // Deterministic so ids derived from it are stable between renders.
            random: builtin("random", () => 0.123456789),
            round: builtin("round", numberFn(Math.round)),
            floor: builtin("floor", numberFn(Math.floor)),
            ceil: builtin("ceil", numberFn(Math.ceil)),
            abs: builtin("abs", numberFn(Math.abs)),
            min: builtin("min", numberFn(Math.min)),
            max: builtin("max", numberFn(Math.max)),
            sqrt: builtin("sqrt", numberFn(Math.sqrt)),
            pow: builtin("pow", numberFn(Math.pow)),
            sin: builtin("sin", numberFn(Math.sin)),
            cos: builtin("cos", numberFn(Math.cos)),
            atan2: builtin("atan2", numberFn(Math.atan2)),
        });
        const objectOnly =
            (fn: (value: Record<string, unknown>) => unknown) =>
            ([value]: unknown[]): unknown =>
                isPlainObject(value)
                    ? fn(value)
                    : Array.isArray(value)
                      ? fn({...value})
                      : UNKNOWN;
        g.declare("Object", {
            entries: builtin(
                "entries",
                objectOnly((value) => Object.entries(value)),
            ),
            keys: builtin(
                "keys",
                objectOnly((value) => Object.keys(value)),
            ),
            values: builtin(
                "values",
                objectOnly((value) => Object.values(value)),
            ),
            assign: builtin("assign", ([target, ...sources]) => {
                if (!isPlainObject(target)) return UNKNOWN;
                for (const source of sources)
                    if (isPlainObject(source)) Object.assign(target, safeCopy(source));
                return target;
            }),
            fromEntries: builtin("fromEntries", ([entries]) =>
                Array.isArray(entries)
                    ? safeCopy(
                          Object.fromEntries(
                              entries.filter((entry) => Array.isArray(entry)),
                          ),
                      )
                    : UNKNOWN,
            ),
            freeze: builtin("freeze", ([value]) => value),
        });
        g.declare("Array", {
            isArray: builtin("isArray", ([value]) => Array.isArray(value)),
            from: builtin("from", ([value, fn]) => {
                let items: unknown[] | undefined;
                if (Array.isArray(value)) items = [...value];
                else if (typeof value === "string") items = [...value];
                else if (
                    isPlainObject(value) &&
                    typeof value.length === "number" &&
                    value.length < 10_000
                ) {
                    items = Array.from({length: value.length});
                }
                if (!items) return UNKNOWN;
                return fn === undefined
                    ? items
                    : items.map((item, index) => this.callValue(fn, [item, index]));
            }),
        });
        const parseIntFn = builtin("parseInt", ([value, radix]) =>
            isPrimitive(value)
                ? Number.parseInt(String(value), radix as number)
                : UNKNOWN,
        );
        const parseFloatFn = builtin("parseFloat", ([value]) =>
            isPrimitive(value) ? Number.parseFloat(String(value)) : UNKNOWN,
        );
        const numberCheck = (fn: (value: number) => boolean) =>
            builtin(fn.name, ([value]) =>
                typeof value === "number"
                    ? fn(value)
                    : value === UNKNOWN
                      ? UNKNOWN
                      : false,
            );
        g.declare("String", new Builtin("String", ([value]) => this.stringify(value)));
        g.declare(
            "Number",
            new Builtin(
                "Number",
                ([value]) => (isPrimitive(value) ? Number(value) : UNKNOWN),
                {
                    parseInt: parseIntFn,
                    parseFloat: parseFloatFn,
                    isFinite: numberCheck(Number.isFinite),
                    isNaN: numberCheck(Number.isNaN),
                    isInteger: numberCheck(Number.isInteger),
                    MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
                },
            ),
        );
        g.declare(
            "Boolean",
            builtin("Boolean", ([value]) =>
                value === UNKNOWN ? UNKNOWN : Boolean(value),
            ),
        );
        g.declare("parseInt", parseIntFn);
        g.declare("parseFloat", parseFloatFn);
        g.declare("isNaN", numberCheck(Number.isNaN));
        g.declare("console", {
            log: builtin("log", () => undefined),
            warn: builtin("warn", () => undefined),
            error: builtin("error", () => undefined),
        });
        g.declare("document", {
            createElementNS: builtin("createElementNS", ([, tag]) =>
                typeof tag === "string" ? new DomNode(tag) : UNKNOWN,
            ),
            createElement: builtin("createElement", ([tag]) =>
                typeof tag === "string" ? new DomNode(tag) : UNKNOWN,
            ),
            createTextNode: builtin("createTextNode", ([text]) =>
                isPrimitive(text) ? String(text) : UNKNOWN,
            ),
        });
        g.declare("React", this.reactNamespace());
    }

    /** Hooks and helpers from `react` / `react/jsx-runtime` / `@mui/material`. */
    reactNamespace(): Record<string, unknown> {
        const builtin = (name: string, fn: (args: unknown[]) => unknown) =>
            new Builtin(name, fn);
        const identity = (name: string) => builtin(name, ([value]) => value);
        const jsx = builtin("jsx", ([type, props]) => {
            const ownProps = isPlainObject(props) ? {...props} : {};
            const children = ownProps.children;
            delete ownProps.children;
            return this.createElement(
                type,
                ownProps,
                children === undefined
                    ? []
                    : Array.isArray(children)
                      ? children
                      : [children],
            );
        });
        return {
            Fragment: FRAGMENT,
            useMemo: builtin("useMemo", ([fn]) => this.callValue(fn, [])),
            useCallback: identity("useCallback"),
            useState: builtin("useState", ([initial]) => [
                initial instanceof Closure ? this.callValue(initial, []) : initial,
                builtin("setState", () => undefined),
            ]),
            useReducer: builtin("useReducer", ([, initial]) => [
                initial,
                builtin("dispatch", () => undefined),
            ]),
            useRef: builtin("useRef", ([initial]) => ({current: initial})),
            useId: builtin("useId", () => `pk-id-${++this.idCounter}`),
            useEffect: builtin("useEffect", () => undefined),
            useLayoutEffect: builtin("useLayoutEffect", () => undefined),
            useInsertionEffect: builtin("useInsertionEffect", () => undefined),
            useImperativeHandle: builtin("useImperativeHandle", () => undefined),
            forwardRef: identity("forwardRef"),
            memo: identity("memo"),
            createElement: builtin("createElement", ([type, props, ...children]) => {
                const ownProps = isPlainObject(props) ? {...props} : {};
                return this.createElement(type, ownProps, children);
            }),
            jsx,
            jsxs: jsx,
            jsxDEV: jsx,
            cloneElement: identity("cloneElement"),
        };
    }
}

function truthy(value: unknown): boolean {
    return value !== UNKNOWN && Boolean(value);
}

function setNodeText(node: DomNode, value: unknown): void {
    node.children =
        isPrimitive(value) && value !== null && value !== undefined
            ? [String(value)]
            : [];
}

function safeCopy(value: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        if (!FORBIDDEN_KEYS.has(key)) out[key] = item;
    }
    return out;
}

export function unwrapExport(statement: t.Statement): t.Node | null | undefined {
    if (statement.type === "ExportNamedDeclaration") return statement.declaration;
    if (statement.type === "ExportDefaultDeclaration") return statement.declaration;
    return statement;
}

/** React's JSX whitespace rules. */
export function normalizeJsxText(value: string): string {
    const lines = value.split(/\r\n|\n|\r/);
    let out = "";
    lines.forEach((line, index) => {
        let trimmed = line.replace(/\t/g, " ");
        if (index !== 0) trimmed = trimmed.replace(/^[ ]+/, "");
        if (index !== lines.length - 1) trimmed = trimmed.replace(/[ ]+$/, "");
        if (!trimmed) return;
        if (out && index !== 0) out += " ";
        out += trimmed;
    });
    return out;
}

export {BudgetExceeded};
