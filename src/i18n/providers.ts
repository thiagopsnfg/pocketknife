import * as path from "node:path";
import * as vscode from "vscode";
import {UNKNOWN} from "../engine/values";
import {escapeMarkdown} from "./text";
import type {I18nCall} from "./scan";
import type {I18nCatalog, Translation} from "./catalog";
import type {DocumentAnalysis, I18nController} from "./controller";

const MAX_PATTERN_MATCHES = 8;

function link(location: Translation["location"], label: string): string {
    if (!location) return label;
    const uri = vscode.Uri.file(location.file).with({fragment: `L${location.line}`});
    return `[${label}](${uri.toString()})`;
}

const COMPACT_LENGTH = 90;

function translationBody(translation: Translation): string {
    if (translation.status === "missing") return "$(warning) *Missing translation*";
    if (translation.status === "error") {
        return `$(error) *${escapeMarkdown(translation.error ?? "Evaluation failed")}*`;
    }
    return translation.text ? translation.markdown : '*""* (empty)';
}

function sourceLink(translation: Translation): string {
    const location = translation.location;
    if (!location) return "";
    return link(location, `${path.basename(location.file)}:${location.line}`);
}

/** Translations of every locale: a compact table for short texts, blocks otherwise. */
export function translationsMarkdown(translations: Translation[]): string {
    const compact = translations.every(
        (item) => !item.text.includes("\n") && item.text.length <= COMPACT_LENGTH,
    );
    const title = (item: Translation, index: number) => {
        const realm = item.realm ? ` \`${item.realm}\`` : "";
        return `${index === 0 ? `**${item.locale}**` : item.locale}${realm}`;
    };
    if (compact) {
        const rows = translations.map(
            (item, index) =>
                `| ${title(item, index)} | ${translationBody(item)} | ${sourceLink(item)} |`,
        );
        return `| | | |\n|:--|:--|--:|\n${rows.join("\n")}`;
    }
    return translations
        .map((item, index) => {
            const source = sourceLink(item);
            return `${title(item, index)}${source ? ` · ${source}` : ""}\n\n${translationBody(item)}`;
        })
        .join("\n\n---\n\n");
}

function describeInput(
    analysis: DocumentAnalysis,
    call: I18nCall,
    locale: string,
    realm: string,
): string {
    const {value, open} = analysis.evaluator(locale, realm).input(call);
    if (value === undefined) return "";
    const format = (item: unknown): string => {
        if (item === UNKNOWN) return "*dynamic*";
        if (typeof item === "string") return `\`${JSON.stringify(item)}\``;
        if (typeof item === "number" || typeof item === "boolean" || item === null)
            return `\`${String(item)}\``;
        return "*object*";
    };
    if (value === UNKNOWN) return "Options: *dynamic*";
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return `Argument: ${format(value)}`;
    const entries = Object.entries(value as Record<string, unknown>).map(
        ([key, item]) => `\`${key}\` ${format(item)}`,
    );
    if (open) entries.push("`...spread` *dynamic*");
    return entries.length ? `Options: ${entries.join(" · ")}` : "";
}

export function buildHover(
    controller: I18nController,
    analysis: DocumentAnalysis,
    call: I18nCall,
): vscode.MarkdownString {
    const {catalog} = analysis;
    const locale = controller.localeFor(catalog);
    const realm = controller.realmFor(catalog);
    const markdown = new vscode.MarkdownString(undefined, true);
    if (!call.key) return patternHover(markdown, catalog, call, locale, realm);

    markdown.appendMarkdown(`$(globe) **i18n** \`${escapeMarkdown(call.key)}\`\n\n`);
    const locales = [locale, ...catalog.locales.filter((item) => item !== locale)];
    const translations = locales.map(
        (item) => analysis.translate(call, item, realm) as Translation,
    );
    markdown.appendMarkdown(translationsMarkdown(translations));

    const notes: string[] = [];
    const input = describeInput(analysis, call, locale, realm);
    if (input) notes.push(input);
    const params = catalog.params(call.key, locale);
    if (params.length) {
        const signature = params
            .map((param) =>
                param.defaultValue === undefined
                    ? param.name
                    : `${param.name} = ${param.defaultValue}`,
            )
            .join(", ");
        notes.push(
            `Params: \`${params[0]?.positional ? `(${signature})` : `{${signature}}`}\``,
        );
    }
    const active = translations[0];
    if (active.placeholders.length) {
        notes.push(
            `$(symbol-variable) Runtime values shown as ${[...new Set(active.placeholders)].map((name) => `\`{${name}}\``).join(", ")}`,
        );
    }
    if (active.defaulted.length) {
        notes.push(
            `$(info) Default used for dynamic ${active.defaulted.map((name) => `\`${name}\``).join(", ")}`,
        );
    }
    for (const warning of active.warnings)
        notes.push(`$(warning) ${escapeMarkdown(warning).replace(/\\`/g, "`")}`);
    if (!realm) {
        const overrides = catalog.overriddenBy(call.key, locale);
        if (overrides.length) {
            const preview = analysis.translate(call, locale, overrides[0]);
            notes.push(
                `$(layers) Overridden in realm ${overrides.map((item) => `\`${item}\``).join(", ")}${preview?.status === "ok" ? `: ${preview.markdown.replace(/ {2}\n/g, " ")}` : ""}`,
            );
        }
    }
    if (notes.length) markdown.appendMarkdown(`\n\n---\n\n${notes.join("  \n")}`);
    return markdown;
}

function patternHover(
    markdown: vscode.MarkdownString,
    catalog: I18nCatalog,
    call: I18nCall,
    locale: string,
    realm: string,
): vscode.MarkdownString {
    let regex: RegExp;
    try {
        regex = new RegExp(call.keyPattern ?? "^$");
    } catch {
        return markdown;
    }
    const matches = catalog.keys(locale).filter((key) => regex.test(key));
    markdown.appendMarkdown(
        `$(globe) **i18n** dynamic key · ${matches.length} matching key${matches.length === 1 ? "" : "s"}\n\n`,
    );
    for (const key of matches.slice(0, MAX_PATTERN_MATCHES)) {
        const translation = catalog.translate(
            key,
            {value: UNKNOWN},
            locale,
            realm || undefined,
        );
        const text =
            translation.status === "ok"
                ? translation.markdown.replace(/ {2}\n/g, " ")
                : "*—*";
        markdown.appendMarkdown(
            `- ${link(translation.location, `\`${escapeMarkdown(key)}\``)} ${text}\n`,
        );
    }
    if (matches.length > MAX_PATTERN_MATCHES)
        markdown.appendMarkdown(
            `- *…and ${matches.length - MAX_PATTERN_MATCHES} more*\n`,
        );
    return markdown;
}

export class I18nHoverProvider implements vscode.HoverProvider {
    constructor(private readonly controller: I18nController) {}

    provideHover(
        document: vscode.TextDocument,
        position: vscode.Position,
    ): vscode.Hover | undefined {
        const analysis = this.controller.analyze(document);
        const call = analysis?.callAt(document.offsetAt(position));
        if (!analysis || !call) return undefined;
        const range = new vscode.Range(
            document.positionAt(call.start),
            document.positionAt(call.end),
        );
        return new vscode.Hover(buildHover(this.controller, analysis, call), range);
    }
}

/** Ctrl+click on a key opens its translation in the preview locale. */
export class I18nDefinitionProvider implements vscode.DefinitionProvider {
    constructor(private readonly controller: I18nController) {}

    provideDefinition(
        document: vscode.TextDocument,
        position: vscode.Position,
    ): vscode.LocationLink[] | undefined {
        const analysis = this.controller.analyze(document);
        if (!analysis) return undefined;
        const offset = document.offsetAt(position);
        const call = analysis.calls.find(
            (item) => item.key && offset >= item.keyStart && offset <= item.keyEnd,
        );
        if (!call?.key) return undefined;
        const {catalog} = analysis;
        const location = catalog.location(
            call.key,
            this.controller.localeFor(catalog),
            this.controller.realmFor(catalog),
        );
        if (!location) return undefined;
        const target = new vscode.Position(location.line - 1, location.column - 1);
        return [
            {
                originSelectionRange: new vscode.Range(
                    document.positionAt(call.keyStart),
                    document.positionAt(call.keyEnd),
                ),
                targetUri: vscode.Uri.file(location.file),
                targetRange: new vscode.Range(target, target),
            },
        ];
    }
}

class KeyCompletionItem extends vscode.CompletionItem {
    constructor(
        readonly key: string,
        readonly catalog: I18nCatalog,
        range: vscode.Range,
    ) {
        super(key, vscode.CompletionItemKind.Text);
        this.range = range;
    }
}

/** Completes translation keys inside `i18n("…")` and `<Translate id="…">`, previewing each one. */
export class I18nCompletionProvider
    implements vscode.CompletionItemProvider<KeyCompletionItem>
{
    constructor(private readonly controller: I18nController) {}

    provideCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
    ): KeyCompletionItem[] | undefined {
        const settings = this.controller.current;
        if (!settings.enabled) return undefined;
        const prefix = document.lineAt(position.line).text.slice(0, position.character);
        const names = settings.functions.map(escapeRegExp).join("|");
        const components = settings.components.map(escapeRegExp).join("|");
        const pattern = new RegExp(
            `(?:\\b(?:${names || "\\u0000"})\\s*\\(\\s*|<(?:${components || "\\u0000"})\\b[^>]*\\bid=\\{?\\s*)(["'\`])([\\w.\\-:/]*)$`,
        );
        const match = pattern.exec(prefix);
        if (!match) return undefined;
        const catalog = this.controller.catalogFor(document);
        if (!catalog) return undefined;
        const typed = match[2];
        const suffix =
            /^[\w.\-:/]*/.exec(
                document.lineAt(position.line).text.slice(position.character),
            )?.[0] ?? "";
        const range = new vscode.Range(
            position.translate(0, -typed.length),
            position.translate(0, suffix.length),
        );
        return catalog
            .keys(this.controller.localeFor(catalog))
            .map((key) => new KeyCompletionItem(key, catalog, range));
    }

    resolveCompletionItem(item: KeyCompletionItem): KeyCompletionItem {
        const {catalog, key} = item;
        const locale = this.controller.localeFor(catalog);
        const realm = this.controller.realmFor(catalog) || undefined;
        const active = catalog.translate(key, {value: undefined}, locale, realm);
        item.detail =
            active.status === "ok" ? active.text.replace(/\s+/g, " ") : undefined;
        const documentation = new vscode.MarkdownString(undefined, true);
        const locales = [locale, ...catalog.locales.filter((other) => other !== locale)];
        const translations = locales.map((other) =>
            other === locale
                ? active
                : catalog.translate(key, {value: undefined}, other, realm),
        );
        documentation.appendMarkdown(`${translationsMarkdown(translations)}\n\n`);
        const params = catalog.params(key, locale);
        if (params.length) {
            documentation.appendMarkdown(
                `---\n\nParams: \`${params.map((param) => (param.defaultValue === undefined ? param.name : `${param.name} = ${param.defaultValue}`)).join(", ")}\``,
            );
        }
        item.documentation = documentation;
        return item;
    }
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
