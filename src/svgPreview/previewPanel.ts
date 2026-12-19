import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import {usesMuiSvgIcon} from "./detect";
import type {MuiIconResolver} from "./muiResolver";
import type {ModuleHost} from "../engine/modules";
import {extractIcons, type ExtractedIcon, type ExtractResult} from "./extract";

const VIEW_TYPE = "pocketknife.svgPreview";
const UPDATE_DELAY = 250;
/** Folder view: files scanned at most, so a huge folder cannot freeze the extension host. */
const MAX_FOLDER_FILES = 500;
const ICON_FILE = /\.(?:[cm]?jsx?|tsx?|svg)$/i;
const TEST_FILE = /\.(?:spec|test|stories)\.[^.]+$/i;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "build", "coverage"]);
/** Cheap pre-check before parsing a file of the folder view. */
const MAY_HAVE_ICONS = /<svg\b|["']svg["']/;

export type PreviewScope = "file" | "folder";

type WebviewMessage =
    | {type: "ready"}
    | {type: "reveal"; line: number; column: number; file?: string}
    | {type: "setScope"; scope: PreviewScope}
    | {type: "setProp"; id: string; name: string; value: unknown}
    | {type: "resetProps"; id: string}
    | {type: "copy"; text: string; label: string};

export interface PreviewSettings {
    includeMuiImports: boolean;
    followActiveEditor: boolean;
    defaultSize: number;
}

export interface PreviewServices {
    muiResolver: MuiIconResolver;
    moduleHost: ModuleHost;
    settings: () => PreviewSettings;
}

export interface PreviewTarget {
    document?: vscode.TextDocument;
    /** Folder of the folder view (defaults to the document's folder). */
    folder?: string;
    scope: PreviewScope;
}

/** Icon sent to the webview; the folder view adds the file it comes from. */
type PanelIcon = ExtractedIcon & {file?: string; filePath?: string};

interface FolderEntry {
    text: string;
    result: ExtractResult;
}

export class SvgPreviewPanel implements vscode.Disposable {
    private static current: SvgPreviewPanel | undefined;

    private document: vscode.TextDocument | undefined;
    private scope: PreviewScope = "file";
    private folder: string | undefined;
    private readonly overrides = new Map<
        string,
        Record<string, Record<string, unknown>>
    >();
    private readonly lastIcons = new Map<string, ExtractedIcon[]>();
    /** Project files the file view depends on (e.g. a `useThemeColor` hook). */
    private dependencies = new Set<string>();
    /** Folder view: last extraction of each file, reused while its text is unchanged. */
    private readonly folderCache = new Map<string, FolderEntry>();
    private folderWatcher: vscode.FileSystemWatcher | undefined;
    private readonly disposables: vscode.Disposable[] = [];
    private timer: NodeJS.Timeout | undefined;
    private generation = 0;
    private ready = false;

    static show(
        context: vscode.ExtensionContext,
        target: PreviewTarget,
        services: PreviewServices,
    ): void {
        let current = SvgPreviewPanel.current;
        if (current) {
            current.panel.reveal(vscode.ViewColumn.Beside, true);
        } else {
            const panel = vscode.window.createWebviewPanel(
                VIEW_TYPE,
                "Icon Preview",
                {viewColumn: vscode.ViewColumn.Beside, preserveFocus: true},
                {
                    enableScripts: true,
                    retainContextWhenHidden: true,
                    localResourceRoots: [
                        vscode.Uri.joinPath(context.extensionUri, "resources", "media"),
                    ],
                },
            );
            current = new SvgPreviewPanel(panel, context, services);
            SvgPreviewPanel.current = current;
        }
        current.setTarget(target);
    }

    /** Called when the active editor changes; follows it when it has previewable icons. */
    static follow(document: vscode.TextDocument): void {
        const current = SvgPreviewPanel.current;
        if (!current?.services.settings().followActiveEditor) return;
        if (current.document?.uri.toString() === document.uri.toString()) return;
        if (current.scope === "folder" && current.isInFolder(document.uri.fsPath)) {
            // Same folder: the view does not change, but "File" must show this document.
            current.document = document;
            return;
        }
        current.setTarget({document, scope: current.scope});
    }

    static documentChanged(document: vscode.TextDocument): void {
        if (document.uri.scheme !== "file") return;
        SvgPreviewPanel.current?.fileChanged(document.uri.fsPath);
    }

    static refresh(): void {
        const current = SvgPreviewPanel.current;
        if (!current) return;
        current.folderCache.clear();
        current.scheduleUpdate();
    }

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        context: vscode.ExtensionContext,
        private readonly services: PreviewServices,
    ) {
        panel.iconPath = vscode.Uri.joinPath(
            context.extensionUri,
            "resources",
            "media",
            "preview.svg",
        );
        panel.webview.html = this.html(context.extensionUri);
        panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
        panel.webview.onDidReceiveMessage(
            (message: WebviewMessage) => this.onMessage(message),
            undefined,
            this.disposables,
        );
        vscode.workspace.onDidCloseTextDocument(
            (document) => {
                this.overrides.delete(document.uri.toString());
                this.lastIcons.delete(document.uri.toString());
            },
            undefined,
            this.disposables,
        );
    }

    // -------------------------------------------------------------------- target

    private setTarget(target: PreviewTarget): void {
        if (target.document) this.document = target.document;
        this.scope = target.scope;
        if (this.scope === "folder") {
            const documentFile = this.document?.uri.fsPath;
            const folder =
                target.folder ??
                (documentFile && !this.isInFolder(documentFile)
                    ? path.dirname(documentFile)
                    : this.folder);
            this.setFolder(folder);
        }
        this.updateTitle();
        this.update();
    }

    private setFolder(folder: string | undefined): void {
        if (folder === this.folder) return;
        this.folder = folder;
        this.folderCache.clear();
        this.folderWatcher?.dispose();
        this.folderWatcher = undefined;
        if (!folder) return;
        // Catches changes made outside the editor (git checkout, new files...).
        const watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(folder), "**/*"),
        );
        const changed = (uri: vscode.Uri) => this.fileChanged(uri.fsPath);
        watcher.onDidCreate(changed);
        watcher.onDidChange(changed);
        watcher.onDidDelete(changed);
        this.folderWatcher = watcher;
    }

    private isInFolder(file: string): boolean {
        if (!this.folder) return false;
        const relative = path.relative(this.folder, file);
        return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
    }

    private updateTitle(): void {
        if (this.scope === "folder" && this.folder) {
            this.panel.title = `Icons · ${path.basename(this.folder)}/`;
        } else if (this.document) {
            this.panel.title = `Icons · ${path.basename(this.document.fileName)}`;
        }
    }

    private fileChanged(file: string): void {
        if (this.scope === "file") {
            if (this.document?.uri.fsPath === file || this.dependencies.has(file))
                this.scheduleUpdate();
            return;
        }
        let affected = this.isInFolder(file);
        for (const [cached, entry] of this.folderCache) {
            if (entry.result.dependencies?.includes(file)) {
                this.folderCache.delete(cached);
                affected = true;
            }
        }
        if (affected) this.scheduleUpdate();
    }

    // -------------------------------------------------------------------- render

    private scheduleUpdate(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.update(), UPDATE_DELAY);
    }

    private update(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        if (!this.ready) return;
        const generation = ++this.generation;
        const render =
            this.scope === "folder" && this.folder
                ? this.renderFolder(this.folder)
                : Promise.resolve(this.renderFile());
        void render.then((message) => {
            // A newer update started while the folder was being scanned.
            if (generation === this.generation)
                void this.panel.webview.postMessage(message);
        });
    }

    private extract(code: string, fileName: string, overrides?: ExtractOverrides) {
        const settings = this.services.settings();
        return extractIcons(code, {
            fileName,
            overrides,
            includeMuiImports: settings.includeMuiImports,
            resolveMuiIcon: (icon) => this.services.muiResolver.resolve(fileName, icon),
            moduleHost: this.services.moduleHost,
        });
    }

    private renderFile(): Record<string, unknown> {
        const document = this.document;
        if (!document) {
            return {
                type: "render",
                scope: "file",
                fileName: "Icon Preview",
                relativePath: "",
                icons: [],
                emptyMessage: "Open a file with SVG icons to preview it.",
                overrides: {},
            };
        }
        const key = document.uri.toString();
        const result = this.extract(
            document.getText(),
            document.fileName,
            this.overrides.get(key),
        );
        this.dependencies = new Set(result.dependencies);
        // Keep the last good render while the file has a syntax error (mid-edit).
        let icons = result.icons;
        let stale = false;
        if (result.error && !icons.length && this.lastIcons.has(key)) {
            icons = this.lastIcons.get(key) ?? [];
            stale = true;
        } else if (!result.error) {
            this.lastIcons.set(key, icons);
        }
        return {
            type: "render",
            scope: "file",
            fileName: path.basename(document.fileName),
            relativePath: vscode.workspace.asRelativePath(document.uri),
            icons,
            error: result.error,
            stale,
            overrides: this.overrides.get(key) ?? {},
        };
    }

    private async renderFolder(folder: string): Promise<Record<string, unknown>> {
        const {files, truncated} = await listIconFiles(folder);
        const icons: PanelIcon[] = [];
        let fileCount = 0;
        const seen = new Set<string>();
        for (const file of files) {
            seen.add(file);
            const text = await this.readText(file);
            if (text === undefined) continue;
            const isSvg = /\.svg$/i.test(file);
            if (!isSvg && !usesMuiSvgIcon(text) && !MAY_HAVE_ICONS.test(text)) continue;
            const result = this.folderResult(file, text);
            if (!result.icons.length) continue;
            fileCount++;
            const relative = path.relative(folder, file).split(path.sep).join("/");
            for (const icon of result.icons) {
                icons.push({
                    ...icon,
                    id: `${relative}#${icon.id}`,
                    // The folder view has no per-icon props: they are edited in the file view.
                    controls: [],
                    file: relative,
                    filePath: file,
                });
            }
        }
        for (const cached of this.folderCache.keys())
            if (!seen.has(cached)) this.folderCache.delete(cached);
        const label = vscode.workspace.asRelativePath(vscode.Uri.file(folder));
        return {
            type: "render",
            scope: "folder",
            fileName: `${path.basename(folder)}/`,
            relativePath: `${label} · ${fileCount} file${fileCount === 1 ? "" : "s"}`,
            icons,
            error: truncated
                ? `Only the first ${MAX_FOLDER_FILES} files of this folder were scanned.`
                : undefined,
            emptyMessage: "No SVG icons were found in this folder.",
            overrides: {},
        };
    }

    private folderResult(file: string, text: string): ExtractResult {
        const cached = this.folderCache.get(file);
        if (cached?.text === text) return cached.result;
        const result = this.extract(text, file);
        // Keep the last good render of a file that is being edited (syntax error).
        if (result.error && !result.icons.length && cached) return cached.result;
        this.folderCache.set(file, {text, result});
        return result;
    }

    private async readText(file: string): Promise<string | undefined> {
        const open = vscode.workspace.textDocuments.find(
            (document) => document.uri.scheme === "file" && document.uri.fsPath === file,
        );
        if (open) return open.getText();
        try {
            return await fs.promises.readFile(file, "utf8");
        } catch {
            return undefined;
        }
    }

    // ------------------------------------------------------------------ messages

    private async onMessage(message: WebviewMessage): Promise<void> {
        switch (message.type) {
            case "ready":
                this.ready = true;
                await this.panel.webview.postMessage({
                    type: "init",
                    defaultSize: this.services.settings().defaultSize,
                });
                this.update();
                return;
            case "reveal":
                await this.reveal(message.line, message.column, message.file);
                return;
            case "setScope":
                if (message.scope === this.scope) return;
                this.setTarget({scope: message.scope === "folder" ? "folder" : "file"});
                return;
            case "setProp": {
                const document = this.document;
                if (!document) return;
                const key = document.uri.toString();
                const fileOverrides = this.overrides.get(key) ?? {};
                fileOverrides[message.id] = {
                    ...fileOverrides[message.id],
                    [message.name]: message.value,
                };
                this.overrides.set(key, fileOverrides);
                this.update();
                return;
            }
            case "resetProps": {
                const fileOverrides =
                    this.document && this.overrides.get(this.document.uri.toString());
                if (fileOverrides) delete fileOverrides[message.id];
                this.update();
                return;
            }
            case "copy":
                await vscode.env.clipboard.writeText(message.text);
                vscode.window.setStatusBarMessage(
                    `$(check) ${message.label} copied to clipboard`,
                    2500,
                );
                return;
        }
    }

    private async reveal(line: number, column: number, file?: string): Promise<void> {
        let target = this.document;
        if (file) {
            // Only files the folder view listed can be opened from the webview.
            if (!this.isInFolder(file)) return;
            target = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        }
        if (!target) return;
        const position = new vscode.Position(
            Math.max(0, line - 1),
            Math.max(0, column - 1),
        );
        const uri = target.uri.toString();
        const visible = vscode.window.visibleTextEditors.find(
            (editor) => editor.document.uri.toString() === uri,
        );
        const editor = await vscode.window.showTextDocument(target, {
            viewColumn: visible?.viewColumn ?? vscode.ViewColumn.One,
            preserveFocus: false,
        });
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(
            new vscode.Range(position, position),
            vscode.TextEditorRevealType.InCenterIfOutsideViewport,
        );
    }

    private html(extensionUri: vscode.Uri): string {
        const webview = this.panel.webview;
        const media = vscode.Uri.joinPath(extensionUri, "resources", "media");
        const script = webview.asWebviewUri(vscode.Uri.joinPath(media, "svgPreview.js"));
        const style = webview.asWebviewUri(vscode.Uri.joinPath(media, "svgPreview.css"));
        const nonce = Array.from({length: 32}, () => Math.random().toString(36)[2]).join(
            "",
        );
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${style}">
  <title>Icon Preview</title>
</head>
<body>
  <header class="toolbar">
    <div class="file">
      <span class="file-name" id="file-name">Icon Preview</span>
      <span class="file-path" id="file-path"></span>
    </div>
    <div class="controls">
      <div class="group segmented" role="group" aria-label="Scope">
        <button type="button" data-scope="file" title="Icons of the current file">File</button>
        <button type="button" data-scope="folder" title="Every icon of the current file's folder, side by side">Folder</button>
      </div>
      <input id="filter" class="filter" type="search" placeholder="Filter icons…" aria-label="Filter icons">
      <label class="group" title="Preview size">
        <span>Size</span>
        <input id="size" type="range" min="12" max="256" step="4">
        <span id="size-value" class="value"></span>
      </label>
      <div class="group segmented" role="group" aria-label="Background">
        <button type="button" data-bg="theme" title="Editor background">Theme</button>
        <button type="button" data-bg="light" title="Light background">Light</button>
        <button type="button" data-bg="dark" title="Dark background">Dark</button>
        <button type="button" data-bg="checker" title="Transparent (checkerboard)">Grid</button>
      </div>
      <label class="group" title="Color used for currentColor">
        <span>Color</span>
        <input id="color" type="color">
        <button type="button" id="color-reset" class="link" title="Use the default color">Reset</button>
      </label>
    </div>
  </header>
  <div id="banner" class="banner" hidden></div>
  <main id="grid" class="grid"></main>
  <div id="empty" class="empty" hidden></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
    }

    dispose(): void {
        if (this.timer) clearTimeout(this.timer);
        this.folderWatcher?.dispose();
        SvgPreviewPanel.current = undefined;
        for (const disposable of this.disposables.splice(0)) disposable.dispose();
    }
}

type ExtractOverrides = Record<string, Record<string, unknown>>;

/** Script and SVG files of `folder` (recursive, sorted), skipping tests and build output. */
async function listIconFiles(
    folder: string,
): Promise<{files: string[]; truncated: boolean}> {
    const files: string[] = [];
    let truncated = false;
    const walk = async (dir: string): Promise<void> => {
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, {withFileTypes: true});
        } catch {
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        const subdirs: string[] = [];
        for (const entry of entries) {
            if (entry.name.startsWith(".")) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED_DIRS.has(entry.name)) subdirs.push(full);
            } else if (
                entry.isFile() &&
                ICON_FILE.test(entry.name) &&
                !TEST_FILE.test(entry.name) &&
                !entry.name.endsWith(".d.ts")
            ) {
                if (files.length >= MAX_FOLDER_FILES) {
                    truncated = true;
                    return;
                }
                files.push(full);
            }
        }
        // Files of a folder come before the ones of its subfolders.
        for (const subdir of subdirs) {
            if (truncated) return;
            await walk(subdir);
        }
    };
    await walk(folder);
    return {files, truncated};
}
