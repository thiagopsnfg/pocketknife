import * as path from "node:path";
import * as vscode from "vscode";
import {I18nDecorations} from "./decorations";
import {I18nController, type InlineMode, SECTION} from "./controller";
import {
    I18nCompletionProvider,
    I18nDefinitionProvider,
    I18nHoverProvider,
} from "./providers";

const SELECTOR: vscode.DocumentSelector = [
    {language: "javascript"},
    {language: "javascriptreact"},
    {language: "typescript"},
    {language: "typescriptreact"},
];
const INLINE_MODES: Array<{mode: InlineMode; label: string; detail: string}> = [
    {
        mode: "fold",
        label: "Fold",
        detail: "Show the translation instead of the call, like IntelliJ",
    },
    {
        mode: "annotation",
        label: "Annotation",
        detail: "Show the translation after the call",
    },
    {mode: "off", label: "Off", detail: "Hover only"},
];

export function registerI18nPreview(context: vscode.ExtensionContext): void {
    const controller = new I18nController();
    const decorations = new I18nDecorations(controller);
    const diagnostics = vscode.languages.createDiagnosticCollection("pocketknife-i18n");
    const status = vscode.window.createStatusBarItem(
        "pocketknife.i18n",
        vscode.StatusBarAlignment.Right,
        100,
    );
    status.name = "Pocketknife i18n";
    status.command = "pocketknife.i18n.menu";
    const timers = new Map<string, NodeJS.Timeout>();

    const refreshEditor = (editor: vscode.TextEditor) => {
        decorations.render(editor);
        updateDiagnostics(controller, diagnostics, editor.document);
    };
    const refreshAll = () => {
        for (const editor of vscode.window.visibleTextEditors) refreshEditor(editor);
        updateStatus(controller, status);
    };
    const debounce = (key: string, delay: number, fn: () => void) => {
        clearTimeout(timers.get(key));
        timers.set(
            key,
            setTimeout(() => {
                timers.delete(key);
                fn();
            }, delay),
        );
    };
    const updateSetting = async (name: string, value: unknown) => {
        await vscode.workspace
            .getConfiguration(SECTION)
            .update(name, value, vscode.ConfigurationTarget.Global);
    };

    context.subscriptions.push(
        controller,
        decorations,
        diagnostics,
        status,
        controller.onDidChange(refreshAll),
        vscode.languages.registerHoverProvider(
            SELECTOR,
            new I18nHoverProvider(controller),
        ),
        vscode.languages.registerDefinitionProvider(
            SELECTOR,
            new I18nDefinitionProvider(controller),
        ),
        vscode.languages.registerCompletionItemProvider(
            SELECTOR,
            new I18nCompletionProvider(controller),
            '"',
            "'",
            "`",
        ),
        vscode.window.onDidChangeVisibleTextEditors(refreshAll),
        vscode.window.onDidChangeActiveTextEditor(() => updateStatus(controller, status)),
        vscode.window.onDidChangeTextEditorSelection((event) =>
            decorations.render(event.textEditor, true),
        ),
        vscode.workspace.onDidChangeTextDocument((event) => {
            const document = event.document;
            if (event.contentChanges.length === 0) return;
            const file = document.uri.fsPath;
            debounce(document.uri.toString(), 200, () => {
                // Editing a translation file (even unsaved) refreshes every preview.
                if (document.uri.scheme === "file" && controller.fileChanged(file))
                    return;
                for (const editor of vscode.window.visibleTextEditors) {
                    if (editor.document === document) refreshEditor(editor);
                }
            });
        }),
        vscode.workspace.onDidCloseTextDocument((document) => {
            controller.forget(document);
            diagnostics.delete(document.uri);
            if (document.uri.scheme === "file")
                controller.fileChanged(document.uri.fsPath);
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration(SECTION)) controller.reloadSettings();
        }),
        watchFiles(controller),
        vscode.commands.registerCommand("pocketknife.i18n.menu", () =>
            showMenu(controller, updateSetting),
        ),
        vscode.commands.registerCommand("pocketknife.i18n.toggleInline", async () => {
            const current = controller.current.inline;
            const next =
                INLINE_MODES[
                    (INLINE_MODES.findIndex((item) => item.mode === current) + 1) %
                        INLINE_MODES.length
                ];
            await updateSetting("inline", next.mode);
            vscode.window.setStatusBarMessage(
                `$(globe) i18n inline preview: ${next.label}`,
                2000,
            );
        }),
        vscode.commands.registerCommand("pocketknife.i18n.reload", () =>
            controller.reload(),
        ),
        {dispose: () => timers.forEach((timer) => clearTimeout(timer))},
    );
    refreshAll();
}

function watchFiles(controller: I18nController): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(
        "**/*.{js,jsx,ts,tsx,mjs,json}",
    );
    const changed = (uri: vscode.Uri) => {
        if (!uri.fsPath.includes(`${path.sep}node_modules${path.sep}`)) {
            controller.fileChanged(uri.fsPath);
        }
    };
    watcher.onDidChange(changed);
    watcher.onDidCreate(changed);
    watcher.onDidDelete(changed);
    return watcher;
}

function updateStatus(controller: I18nController, status: vscode.StatusBarItem): void {
    const document = vscode.window.activeTextEditor?.document;
    const analysis = document ? controller.analyze(document) : undefined;
    if (!analysis) {
        status.hide();
        return;
    }
    const {catalog} = analysis;
    const locale = controller.localeFor(catalog);
    const realm = controller.realmFor(catalog);
    const inline = controller.current.inline;
    status.text = `$(globe) ${locale}${realm ? ` · ${realm}` : ""}${inline === "off" ? " $(eye-closed)" : ""}`;
    status.tooltip = new vscode.MarkdownString(
        `**Pocketknife i18n preview**\n\nLocale \`${locale}\` · inline \`${inline}\`${realm ? ` · realm \`${realm}\`` : ""}\n\n${analysis.calls.length} translation call${analysis.calls.length === 1 ? "" : "s"} in this file. Click to change.`,
    );
    status.show();
}

type MenuItem = vscode.QuickPickItem & {run?: () => Thenable<void> | void};

async function showMenu(
    controller: I18nController,
    updateSetting: (name: string, value: unknown) => Thenable<void>,
): Promise<void> {
    const document = vscode.window.activeTextEditor?.document;
    const catalog = document ? controller.catalogFor(document) : undefined;
    const settings = controller.current;
    const check = (active: boolean) => (active ? "$(check) " : "$(blank) ");
    const items: MenuItem[] = [];
    if (catalog) {
        const locale = controller.localeFor(catalog);
        items.push({label: "Preview locale", kind: vscode.QuickPickItemKind.Separator});
        for (const item of catalog.locales) {
            items.push({
                label: `${check(item === locale)}${item}`,
                run: () => updateSetting("locale", item),
            });
        }
        if (catalog.realms.length) {
            const realm = controller.realmFor(catalog);
            items.push({
                label: "Realm overrides",
                kind: vscode.QuickPickItemKind.Separator,
            });
            items.push({
                label: `${check(!realm)}None`,
                run: () => updateSetting("realm", ""),
            });
            for (const item of catalog.realms) {
                items.push({
                    label: `${check(item === realm)}${item}`,
                    run: () => updateSetting("realm", item),
                });
            }
        }
    }
    items.push({label: "Inline preview", kind: vscode.QuickPickItemKind.Separator});
    for (const item of INLINE_MODES) {
        items.push({
            label: `${check(settings.inline === item.mode)}${item.label}`,
            detail: item.detail,
            run: () => updateSetting("inline", item.mode),
        });
    }
    items.push({label: "", kind: vscode.QuickPickItemKind.Separator});
    items.push({label: "$(refresh) Reload translations", run: () => controller.reload()});
    const picked = await vscode.window.showQuickPick(items, {
        title: "Pocketknife i18n preview",
        matchOnDetail: true,
    });
    await picked?.run?.();
}

function updateDiagnostics(
    controller: I18nController,
    collection: vscode.DiagnosticCollection,
    document: vscode.TextDocument,
): void {
    const analysis = controller.current.diagnostics
        ? controller.analyze(document)
        : undefined;
    if (!analysis) {
        collection.delete(document.uri);
        return;
    }
    const {catalog} = analysis;
    const realm = controller.realmFor(catalog);
    const locale = controller.localeFor(catalog);
    const out: vscode.Diagnostic[] = [];
    for (const call of analysis.calls) {
        if (!call.key) continue;
        const keyRange = new vscode.Range(
            document.positionAt(call.keyStart),
            document.positionAt(call.keyEnd),
        );
        const missing = catalog.locales.filter(
            (item) => !catalog.has(call.key as string, item, realm || undefined),
        );
        if (missing.length) {
            const realms =
                missing.length === catalog.locales.length
                    ? catalog.overriddenBy(call.key, locale)
                    : [];
            const message = realms.length
                ? `Translation "${call.key}" only exists in realm ${realms.join(", ")}.`
                : missing.length === catalog.locales.length
                  ? `Translation "${call.key}" does not exist: it renders as an empty string.`
                  : `Translation "${call.key}" is missing in ${missing.join(", ")}.`;
            const diagnostic = new vscode.Diagnostic(
                keyRange,
                message,
                realms.length
                    ? vscode.DiagnosticSeverity.Information
                    : vscode.DiagnosticSeverity.Warning,
            );
            diagnostic.source = "Pocketknife i18n";
            diagnostic.code = "missing-translation";
            out.push(diagnostic);
            continue;
        }
        const translation = analysis.translate(call, locale, realm);
        for (const warning of translation?.warnings ?? []) {
            const diagnostic = new vscode.Diagnostic(
                new vscode.Range(
                    document.positionAt(call.start),
                    document.positionAt(call.end),
                ),
                warning.replace(/`/g, ""),
                vscode.DiagnosticSeverity.Warning,
            );
            diagnostic.source = "Pocketknife i18n";
            diagnostic.code = "invalid-params";
            out.push(diagnostic);
        }
    }
    collection.set(document.uri, out);
}
