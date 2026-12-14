import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {ModuleResolver} from "../engine/resolve";
import {I18nCatalog, listLocales, type Translation} from "./catalog";
import {CallEvaluator, scanDocument, type I18nCall} from "./scan";

export type InlineMode = "fold" | "annotation" | "off";

export interface I18nSettings {
    enabled: boolean;
    inline: InlineMode;
    locale: string;
    realm: string;
    maxLength: number;
    directories: string[];
    functions: string[];
    components: string[];
    diagnostics: boolean;
}

export const SECTION = "pocketknife.i18n";

export function readSettings(): I18nSettings {
    const config = vscode.workspace.getConfiguration(SECTION);
    return {
        enabled: config.get<boolean>("enabled", true),
        inline: config.get<InlineMode>("inline", "fold"),
        locale: config.get<string>("locale", "pt-BR"),
        realm: config.get<string>("realm", ""),
        maxLength: Math.max(8, config.get<number>("maxLength", 60)),
        directories: config.get<string[]>("directories", ["src/app/i18n"]),
        functions: config.get<string[]>("functions", ["i18n"]),
        components: config.get<string[]>("components", ["Translate"]),
        diagnostics: config.get<boolean>("diagnostics", true),
    };
}

/** Analysis of one document version: translation calls and their evaluation per locale. */
export class DocumentAnalysis {
    private readonly evaluators = new Map<string, CallEvaluator>();

    constructor(
        readonly version: number,
        readonly calls: I18nCall[],
        readonly catalog: I18nCatalog,
        private readonly functions: string[],
    ) {}

    evaluator(locale: string, realm: string): CallEvaluator {
        const key = `${locale}\u0000${realm}`;
        let evaluator = this.evaluators.get(key);
        if (!evaluator) {
            evaluator = new CallEvaluator(
                this.calls,
                this.catalog,
                locale,
                realm || undefined,
                this.functions,
            );
            this.evaluators.set(key, evaluator);
        }
        return evaluator;
    }

    translate(call: I18nCall, locale: string, realm: string): Translation | undefined {
        return this.evaluator(locale, realm).translate(call);
    }

    /** Innermost call containing `offset`. */
    callAt(offset: number): I18nCall | undefined {
        let found: I18nCall | undefined;
        for (const call of this.calls) {
            if (offset < call.start || offset > call.end) continue;
            if (!found || call.end - call.start < found.end - found.start) found = call;
        }
        return found;
    }
}

/** Owns translation catalogs (one per i18n folder) and document analyses. */
export class I18nController implements vscode.Disposable {
    private settings = readSettings();
    private readonly resolver = new ModuleResolver();
    private readonly catalogs = new Map<string, I18nCatalog>();
    private readonly catalogDirs = new Map<string, string | undefined>();
    private readonly analyses = new Map<string, DocumentAnalysis | undefined>();
    private readonly emitter = new vscode.EventEmitter<void>();
    /** Fired when translations or settings change and every view must refresh. */
    readonly onDidChange = this.emitter.event;

    get current(): I18nSettings {
        return this.settings;
    }

    reloadSettings(): void {
        this.settings = readSettings();
        this.catalogDirs.clear();
        this.analyses.clear();
        this.emitter.fire();
    }

    /** Drops every cached catalog (translations are re-evaluated on next use). */
    reload(): void {
        this.catalogs.clear();
        this.catalogDirs.clear();
        this.analyses.clear();
        this.resolver.clear();
        this.emitter.fire();
    }

    /** Invalidates catalogs that evaluated `file` (a locale file, `commons.js`, utils...). */
    fileChanged(file: string): boolean {
        let changed = false;
        for (const [dir, catalog] of this.catalogs) {
            if (
                file.startsWith(dir + path.sep) ||
                catalog.dependencies().includes(file)
            ) {
                this.catalogs.delete(dir);
                changed = true;
            }
        }
        if (/[\\/](?:js|ts)config\.json$/.test(file)) {
            this.resolver.clear();
            changed = this.catalogs.size > 0 || changed;
            this.catalogs.clear();
        }
        if (changed) {
            this.analyses.clear();
            this.emitter.fire();
        }
        return changed;
    }

    /** True when `document` has an up-to-date analysis (no rescan needed). */
    isFresh(document: vscode.TextDocument): boolean {
        return this.analyses.get(document.uri.toString())?.version === document.version;
    }

    forget(document: vscode.TextDocument): void {
        this.analyses.delete(document.uri.toString());
    }

    analyze(document: vscode.TextDocument): DocumentAnalysis | undefined {
        if (!this.settings.enabled || document.uri.scheme === "output") return undefined;
        if (!/^(?:javascript|typescript)(?:react)?$/.test(document.languageId))
            return undefined;
        const key = document.uri.toString();
        const cached = this.analyses.get(key);
        if (cached && cached.version === document.version) return cached;
        const catalog = this.catalogFor(document);
        let analysis: DocumentAnalysis | undefined;
        if (catalog && !document.uri.fsPath.startsWith(catalog.dir + path.sep)) {
            const {calls} = scanDocument(
                document.getText(),
                document.fileName,
                this.settings,
            );
            analysis = new DocumentAnalysis(
                document.version,
                calls,
                catalog,
                this.settings.functions,
            );
        }
        this.analyses.set(key, analysis);
        return analysis;
    }

    catalogFor(document: vscode.TextDocument): I18nCatalog | undefined {
        if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled")
            return undefined;
        const dir = this.catalogDir(path.dirname(document.uri.fsPath));
        if (!dir) return undefined;
        let catalog = this.catalogs.get(dir);
        if (!catalog) {
            catalog = new I18nCatalog(dir, this.host(), this.settings.locale);
            this.catalogs.set(dir, catalog);
        }
        return catalog;
    }

    /** Locale actually used for previews (falls back to the first available one). */
    localeFor(catalog: I18nCatalog): string {
        return catalog.hasLocale(this.settings.locale)
            ? this.settings.locale
            : catalog.locales[0];
    }

    realmFor(catalog: I18nCatalog): string {
        return catalog.realms.includes(this.settings.realm) ? this.settings.realm : "";
    }

    private catalogDir(startDir: string): string | undefined {
        if (this.catalogDirs.has(startDir)) return this.catalogDirs.get(startDir);
        let dir = startDir;
        let found: string | undefined;
        outer: while (true) {
            for (const relative of this.settings.directories) {
                const candidate = path.resolve(dir, relative);
                if (isDirectory(candidate) && listLocales(candidate).length > 0) {
                    found = candidate;
                    break outer;
                }
            }
            const parent = path.dirname(dir);
            if (parent === dir) break;
            dir = parent;
        }
        this.catalogDirs.set(startDir, found);
        return found;
    }

    private host() {
        return {
            readFile: (file: string): string | undefined => {
                const open = vscode.workspace.textDocuments.find(
                    (document) =>
                        document.uri.scheme === "file" && document.uri.fsPath === file,
                );
                if (open) return open.getText();
                try {
                    return fs.readFileSync(file, "utf8");
                } catch {
                    return undefined;
                }
            },
            resolve: (source: string, fromFile: string) =>
                this.resolver.resolve(source, fromFile),
        };
    }

    dispose(): void {
        this.emitter.dispose();
    }
}

function isDirectory(dir: string): boolean {
    try {
        return fs.statSync(dir).isDirectory();
    } catch {
        return false;
    }
}
