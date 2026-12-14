import * as fs from "node:fs";
import * as path from "node:path";
import type * as t from "@babel/types";
import {Interpreter} from "../engine/interpreter";
import {UNKNOWN, Closure, Placeholder, isPlainObject} from "../engine/values";
import {
    ModuleLoader,
    type ModuleHost,
    type ModuleRecord,
    type SourceLocation,
} from "../engine/modules";
import {toMarkdown, toPlainText} from "./text";

const LOCALE_FILE = /^([a-z]{2,3}(?:[-_][A-Za-z]{2,4})?)\.(?:m?[jt]sx?)$/;

export type TranslationStatus = "ok" | "missing" | "error";

export interface ParamInfo {
    name: string;
    /** Source of the default value (`false`, `""`...), when declared. */
    defaultValue?: string;
    /** Positional (non-destructured) parameter. */
    positional?: boolean;
}

export interface Translation {
    key: string;
    locale: string;
    status: TranslationStatus;
    /** Plain text (markup stripped). */
    text: string;
    markdown: string;
    /** Dynamic params rendered as `{name}`. */
    placeholders: string[];
    /** Dynamic params for which the default value was used. */
    defaulted: string[];
    /** Problems found while evaluating (e.g. an object passed to a positional param). */
    warnings: string[];
    /** Realm whose partial overrides this key. */
    realm?: string;
    location?: SourceLocation;
    error?: string;
}

/** Options passed to a translation, as evaluated at the call site. */
export interface CallInput {
    /** Second `i18n()` argument; `UNKNOWN` when it could not be resolved statically. */
    value: unknown;
    /** True when the options object spreads a dynamic value (`{...props}`). */
    open?: boolean;
}

interface Entry {
    value: unknown;
    record: ModuleRecord;
    realm?: string;
}

/**
 * Translations of a project (`src/app/i18n`): one module per locale (`pt-BR.jsx`...) exporting an
 * object of functions, plus optional realm partials (`partials/edusp.js` -> `{"pt-BR": {...}}`).
 */
export class I18nCatalog {
    readonly locales: string[];
    readonly realms: string[];
    private readonly interpreter = new Interpreter();
    private readonly loader: ModuleLoader;
    private readonly tables = new Map<string, Record<string, unknown> | undefined>();
    private readonly partialTables = new Map<
        string,
        Record<string, Record<string, unknown>> | undefined
    >();
    private readonly cache = new Map<string, Translation>();

    constructor(
        readonly dir: string,
        host: ModuleHost,
        preferredLocale = "pt-BR",
    ) {
        this.loader = new ModuleLoader(this.interpreter, host);
        this.locales = listLocales(dir).sort((a, b) =>
            a === preferredLocale ? -1 : b === preferredLocale ? 1 : a.localeCompare(b),
        );
        this.realms = this.listRealms();
    }

    /** Files evaluated so far; a change to any of them invalidates the catalog. */
    dependencies(): string[] {
        return this.loader.loadedFiles();
    }

    hasLocale(locale: string): boolean {
        return this.locales.includes(locale);
    }

    keys(locale: string): string[] {
        return Object.keys(this.table(locale) ?? {});
    }

    has(key: string, locale: string, realm?: string): boolean {
        return this.entry(key, locale, realm) !== undefined;
    }

    /** Realms whose partial redefines `key` for `locale`. */
    overriddenBy(key: string, locale: string): string[] {
        return this.realms.filter((realm) => {
            const partial = this.partialTable(realm)?.[locale];
            return Boolean(partial && Object.hasOwn(partial, key));
        });
    }

    location(key: string, locale: string, realm?: string): SourceLocation | undefined {
        const entry = this.entry(key, locale, realm);
        return entry ? this.locate(entry, key) : undefined;
    }

    /** Parameters accepted by a translation (from its destructuring pattern). */
    params(key: string, locale: string): ParamInfo[] {
        const value = this.entry(key, locale)?.value;
        return value instanceof Closure ? describeParams(value.node.params[0]) : [];
    }

    translate(
        key: string,
        input: CallInput,
        locale: string,
        realm?: string,
    ): Translation {
        const cacheable = isCacheable(input.value);
        const cacheKey = cacheable
            ? `${locale}\u0000${realm ?? ""}\u0000${key}\u0000${stableKey(input)}`
            : "";
        if (cacheable && this.cache.has(cacheKey))
            return this.cache.get(cacheKey) as Translation;
        const translation = this.evaluate(key, input, locale, realm);
        if (cacheable) this.cache.set(cacheKey, translation);
        return translation;
    }

    private evaluate(
        key: string,
        input: CallInput,
        locale: string,
        realm?: string,
    ): Translation {
        const base: Translation = {
            key,
            locale,
            status: "ok",
            text: "",
            markdown: "",
            placeholders: [],
            defaulted: [],
            warnings: [],
        };
        const entry = this.entry(key, locale, realm);
        if (!entry) return {...base, status: "missing"};
        base.realm = entry.realm;
        base.location = this.locate(entry, key);
        const {value} = entry;
        if (!(value instanceof Closure)) {
            if (value === UNKNOWN)
                return {
                    ...base,
                    status: "error",
                    error: "The translation could not be evaluated.",
                };
            return {...base, text: toPlainText(value), markdown: toMarkdown(value)};
        }
        const {arg, placeholders, defaulted, warnings} = buildArgument(value, input);
        let result: unknown;
        try {
            result = this.interpreter.isolated(() =>
                this.interpreter.callClosure(value, [arg]),
            );
        } catch (error) {
            return {
                ...base,
                status: "error",
                error: (error as Error).message,
                placeholders,
                defaulted,
                warnings,
            };
        }
        if (result === UNKNOWN) {
            return {
                ...base,
                status: "error",
                error: "The translation depends on values that cannot be resolved statically.",
                placeholders,
                defaulted,
                warnings,
            };
        }
        // `i18n()` returns "" for falsy results.
        const normalized =
            result === null || result === undefined || result === false ? "" : result;
        return {
            ...base,
            text: toPlainText(normalized),
            markdown: toMarkdown(normalized, placeholders),
            placeholders,
            defaulted,
            warnings,
        };
    }

    private entry(key: string, locale: string, realm?: string): Entry | undefined {
        if (realm) {
            const partial = this.partialTable(realm)?.[locale];
            if (partial && Object.hasOwn(partial, key)) {
                const record = this.partialRecord(realm);
                if (record) return {value: partial[key], record, realm};
            }
        }
        const table = this.table(locale);
        if (!table || !Object.hasOwn(table, key)) return undefined;
        const record = this.loader.load(this.localeFile(locale) ?? "");
        return record ? {value: table[key], record} : undefined;
    }

    private locate(entry: Entry, key: string): SourceLocation | undefined {
        const own = entry.record.propertyLocation(key);
        if (own) return own;
        // Spread from another module (e.g. `...edusp["pt-BR"]`): follow the imports.
        for (const file of this.loader.importsOf(entry.record.file)) {
            const location = this.loader.load(file)?.propertyLocation(key);
            if (location) return location;
        }
        return undefined;
    }

    private table(locale: string): Record<string, unknown> | undefined {
        if (this.tables.has(locale)) return this.tables.get(locale);
        const file = this.localeFile(locale);
        const value = file ? this.loader.load(file)?.getExport("default") : undefined;
        const table = isPlainObject(value) ? value : undefined;
        this.tables.set(locale, table);
        return table;
    }

    private partialTable(
        realm: string,
    ): Record<string, Record<string, unknown>> | undefined {
        if (this.partialTables.has(realm)) return this.partialTables.get(realm);
        const value = this.partialRecord(realm)?.getExport("default");
        const table = isPlainObject(value)
            ? (value as Record<string, Record<string, unknown>>)
            : undefined;
        this.partialTables.set(realm, table);
        return table;
    }

    private partialRecord(realm: string): ModuleRecord | undefined {
        const file = findModule(path.join(this.dir, "partials", realm));
        return file ? this.loader.load(file) : undefined;
    }

    private localeFile(locale: string): string | undefined {
        return findModule(path.join(this.dir, locale));
    }

    private listRealms(): string[] {
        const dir = path.join(this.dir, "partials");
        try {
            return fs
                .readdirSync(dir)
                .filter(
                    (file) =>
                        /\.(?:m?[jt]sx?)$/.test(file) &&
                        !/^index\.|\.(?:spec|test)\./.test(file),
                )
                .map((file) => file.replace(/\.[^.]+$/, ""))
                .sort();
        } catch {
            return [];
        }
    }
}

export function listLocales(dir: string): string[] {
    try {
        return fs
            .readdirSync(dir)
            .map((file) => LOCALE_FILE.exec(file)?.[1])
            .filter((locale): locale is string => Boolean(locale) && locale !== "index");
    } catch {
        return [];
    }
}

function findModule(base: string): string | undefined {
    for (const extension of [".jsx", ".js", ".tsx", ".ts", ".mjs"]) {
        if (fs.existsSync(base + extension)) return base + extension;
    }
    return undefined;
}

/**
 * Builds the argument passed to a translation function. Static options are passed as-is;
 * dynamic ones become `{name}` placeholders, unless the function declares a boolean/number
 * default for them (flags like `male`), in which case the default is used.
 */
function buildArgument(
    fn: Closure,
    input: CallInput,
): {arg: unknown; placeholders: string[]; defaulted: string[]; warnings: string[]} {
    const placeholders: string[] = [];
    const defaulted: string[] = [];
    const warnings: string[] = [];
    const param = fn.node.params[0];
    const params = describeParams(param);
    const placeholder = (name: string) => {
        placeholders.push(name);
        return new Placeholder(name);
    };
    const flagDefault = (info: ParamInfo | undefined) =>
        info?.defaultValue !== undefined &&
        /^(?:true|false|-?\d+(?:\.\d+)?)$/.test(info.defaultValue);

    if (params.length === 1 && params[0].positional) {
        const value = input.value;
        if (value === UNKNOWN)
            return {arg: placeholder(params[0].name), placeholders, defaulted, warnings};
        if (!isPlainObject(value)) return {arg: value, placeholders, defaulted, warnings};
        if (!usesMembers(fn, params[0].name)) {
            warnings.push(
                `\`${params[0].name}\` is a positional parameter but received an object, which renders as "[object Object]".`,
            );
        }
        const arg = Object.fromEntries(
            Object.entries(value).map(([key, item]) => [
                key,
                item === UNKNOWN ? placeholder(key) : item,
            ]),
        );
        return {arg, placeholders, defaulted, warnings};
    }

    const value = input.value;
    if (value !== UNKNOWN && value !== undefined && !isPlainObject(value)) {
        return {arg: value, placeholders, defaulted, warnings};
    }
    const provided = isPlainObject(value) ? value : {};
    const fullyDynamic = value === UNKNOWN || input.open === true;
    const arg: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(provided)) {
        if (item !== UNKNOWN) {
            arg[name] = item;
            continue;
        }
        const info = params.find((candidate) => candidate.name === name);
        if (flagDefault(info)) defaulted.push(name);
        else arg[name] = placeholder(name);
    }
    if (fullyDynamic) {
        for (const info of params) {
            if (Object.hasOwn(arg, info.name) || defaulted.includes(info.name)) continue;
            if (info.defaultValue !== undefined) defaulted.push(info.name);
            else arg[info.name] = placeholder(info.name);
        }
    }
    return {
        arg: value === undefined && !fullyDynamic ? undefined : arg,
        placeholders,
        defaulted,
        warnings,
    };
}

/** True when the function reads members of `name` (`options.width`), i.e. expects an object. */
function usesMembers(fn: Closure, name: string): boolean {
    let found = false;
    const visit = (node: unknown): void => {
        if (found || !node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            for (const item of node) visit(item);
            return;
        }
        const typed = node as t.Node;
        if (typeof typed.type !== "string") return;
        if (
            (typed.type === "MemberExpression" ||
                typed.type === "OptionalMemberExpression") &&
            typed.object.type === "Identifier" &&
            typed.object.name === name
        ) {
            found = true;
            return;
        }
        for (const [key, value] of Object.entries(typed)) {
            if (key !== "loc" && value && typeof value === "object") visit(value);
        }
    };
    visit(fn.node.body);
    return found;
}

export function describeParams(param: t.Node | undefined): ParamInfo[] {
    if (!param) return [];
    const pattern = param.type === "AssignmentPattern" ? param.left : param;
    if (pattern.type === "Identifier") return [{name: pattern.name, positional: true}];
    if (pattern.type !== "ObjectPattern") return [];
    const out: ParamInfo[] = [];
    for (const property of pattern.properties) {
        if (property.type !== "ObjectProperty" || property.computed) continue;
        const name =
            property.key.type === "Identifier"
                ? property.key.name
                : property.key.type === "StringLiteral"
                  ? property.key.value
                  : undefined;
        if (!name) continue;
        const defaultNode =
            property.value.type === "AssignmentPattern"
                ? property.value.right
                : undefined;
        out.push({name, defaultValue: defaultNode ? sourceOf(defaultNode) : undefined});
    }
    return out;
}

function sourceOf(node: t.Node): string {
    switch (node.type) {
        case "StringLiteral":
            return JSON.stringify(node.value);
        case "NumericLiteral":
        case "BooleanLiteral":
            return String(node.value);
        case "NullLiteral":
            return "null";
        case "Identifier":
            return node.name;
        case "UnaryExpression":
            return node.argument.type === "NumericLiteral"
                ? `${node.operator}${node.argument.value}`
                : "…";
        case "TemplateLiteral":
            return node.expressions.length ? "`…`" : `\`${node.quasis[0].value.raw}\``;
        case "ObjectExpression":
            return node.properties.length ? "{…}" : "{}";
        case "ArrayExpression":
            return node.elements.length ? "[…]" : "[]";
        default:
            return "…";
    }
}

function isCacheable(value: unknown): boolean {
    if (value === undefined || value === UNKNOWN) return true;
    if (value === null || typeof value !== "object") return typeof value !== "function";
    if (Array.isArray(value)) return false;
    return (
        isPlainObject(value) &&
        Object.values(value).every((item) => item === UNKNOWN || isCacheable(item))
    );
}

function stableKey(input: CallInput): string {
    const replacer = (_: string, item: unknown) =>
        item === UNKNOWN ? "\u0000unknown" : item;
    return `${input.open ? "open:" : ""}${JSON.stringify(input.value ?? null, replacer)}`;
}
