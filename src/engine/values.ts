import type * as t from "@babel/types";
import type {Scope} from "./scope";

/** A value the static evaluator could not resolve (props from parents, hooks, imports...). */
export const UNKNOWN: unique symbol = Symbol("unknown");
export type Unknown = typeof UNKNOWN;

export const FRAGMENT: unique symbol = Symbol("fragment");

/** Marker for MUI's `SvgIcon` component. */
export const SVG_ICON: unique symbol = Symbol("SvgIcon");

export type ElementTag = string | typeof FRAGMENT | typeof SVG_ICON | Unknown;

/** Result of evaluating a JSX element or a `jsx()`/`createElement()` call. */
export class ElementValue {
    constructor(
        public tag: ElementTag,
        public props: Record<string, unknown>,
        public children: unknown[],
    ) {}
}

/** Element created imperatively with `document.createElementNS`. */
export class DomNode {
    attrs = new Map<string, string>();
    children: Array<DomNode | string> = [];
    style: Record<string, unknown> = {};
    rawInner?: string;

    constructor(public tag: string) {}
}

export type FunctionNode =
    | t.FunctionDeclaration
    | t.FunctionExpression
    | t.ArrowFunctionExpression
    | t.ObjectMethod;

export class Closure {
    constructor(
        public node: FunctionNode,
        public scope: Scope,
        public name?: string,
    ) {}
}

export type BuiltinFn = (args: unknown[], thisArg: unknown) => unknown;

export class Builtin {
    constructor(
        public name: string,
        public fn: BuiltinFn,
        /** Static members (e.g. `Number.parseInt`). */
        public statics: Record<string, unknown> = {},
    ) {}
}

/** Result of `createSvgIcon(element, name)`. */
export class IconComponent {
    constructor(
        public element: unknown,
        public displayName?: string,
    ) {}
}

/** Stand-in for a value only known at runtime (a prop, state...). Renders as `{name}`. */
export class Placeholder {
    constructor(public name: string) {}

    toString(): string {
        return `{${this.name}}`;
    }
}

/** Result of `styled(Component)` — calling it (or tagging a template) returns the component. */
export class StyledFactory {
    constructor(public component: unknown) {}
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== "object") return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

export function isPrimitive(
    value: unknown,
): value is string | number | boolean | null | undefined {
    return (
        value === null ||
        (typeof value !== "object" &&
            typeof value !== "function" &&
            typeof value !== "symbol")
    );
}
