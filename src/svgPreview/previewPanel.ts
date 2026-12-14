import * as path from "node:path";
import * as vscode from "vscode";
import type {MuiIconResolver} from "./muiResolver";
import {extractIcons, type ExtractedIcon} from "./extract";

const VIEW_TYPE = "pocketknife.svgPreview";
const UPDATE_DELAY = 250;

type WebviewMessage =
    | {type: "ready"}
    | {type: "reveal"; line: number; column: number}
    | {type: "setProp"; id: string; name: string; value: unknown}
    | {type: "resetProps"; id: string}
    | {type: "copy"; text: string; label: string};

export interface PreviewSettings {
    includeMuiImports: boolean;
    followActiveEditor: boolean;
    defaultSize: number;
}

export class SvgPreviewPanel implements vscode.Disposable {
    private static current: SvgPreviewPanel | undefined;

    private document: vscode.TextDocument | undefined;
    private readonly overrides = new Map<
        string,
        Record<string, Record<string, unknown>>
    >();
    private readonly lastIcons = new Map<string, ExtractedIcon[]>();
    private readonly disposables: vscode.Disposable[] = [];
    private timer: NodeJS.Timeout | undefined;
    private ready = false;

    static show(
        context: vscode.ExtensionContext,
        document: vscode.TextDocument,
        resolver: MuiIconResolver,
        settings: () => PreviewSettings,
    ): void {
        if (SvgPreviewPanel.current) {
            SvgPreviewPanel.current.panel.reveal(vscode.ViewColumn.Beside, true);
            SvgPreviewPanel.current.setDocument(document);
            return;
        }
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
        SvgPreviewPanel.current = new SvgPreviewPanel(panel, context, resolver, settings);
        SvgPreviewPanel.current.setDocument(document);
    }

    /** Called when the active editor changes; follows it when it has previewable icons. */
    static follow(document: vscode.TextDocument): void {
        const current = SvgPreviewPanel.current;
        if (!current?.settings().followActiveEditor) return;
        if (current.document?.uri.toString() === document.uri.toString()) return;
        current.setDocument(document);
    }

    static documentChanged(document: vscode.TextDocument): void {
        const current = SvgPreviewPanel.current;
        if (current?.document?.uri.toString() === document.uri.toString())
            current.scheduleUpdate();
    }

    static refresh(): void {
        SvgPreviewPanel.current?.scheduleUpdate();
    }

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        context: vscode.ExtensionContext,
        private readonly resolver: MuiIconResolver,
        private readonly settings: () => PreviewSettings,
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

    private setDocument(document: vscode.TextDocument): void {
        this.document = document;
        this.panel.title = `Icons · ${path.basename(document.fileName)}`;
        this.update();
    }

    private scheduleUpdate(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.update(), UPDATE_DELAY);
    }

    private update(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        const document = this.document;
        if (!document || !this.ready) return;
        const key = document.uri.toString();
        const settings = this.settings();
        const result = extractIcons(document.getText(), {
            fileName: document.fileName,
            overrides: this.overrides.get(key),
            includeMuiImports: settings.includeMuiImports,
            resolveMuiIcon: (icon) => this.resolver.resolve(document.fileName, icon),
        });
        // Keep the last good render while the file has a syntax error (mid-edit).
        let icons = result.icons;
        let stale = false;
        if (result.error && !icons.length && this.lastIcons.has(key)) {
            icons = this.lastIcons.get(key) ?? [];
            stale = true;
        } else if (!result.error) {
            this.lastIcons.set(key, icons);
        }
        void this.panel.webview.postMessage({
            type: "render",
            fileName: path.basename(document.fileName),
            relativePath: vscode.workspace.asRelativePath(document.uri),
            icons,
            error: result.error,
            stale,
            overrides: this.overrides.get(key) ?? {},
        });
    }

    private async onMessage(message: WebviewMessage): Promise<void> {
        switch (message.type) {
            case "ready":
                this.ready = true;
                await this.panel.webview.postMessage({
                    type: "init",
                    defaultSize: this.settings().defaultSize,
                });
                this.update();
                return;
            case "reveal":
                await this.reveal(message.line, message.column);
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

    private async reveal(line: number, column: number): Promise<void> {
        if (!this.document) return;
        const position = new vscode.Position(
            Math.max(0, line - 1),
            Math.max(0, column - 1),
        );
        const visible = vscode.window.visibleTextEditors.find(
            (editor) => editor.document.uri.toString() === this.document?.uri.toString(),
        );
        const editor = await vscode.window.showTextDocument(this.document, {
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
        SvgPreviewPanel.current = undefined;
        for (const disposable of this.disposables.splice(0)) disposable.dispose();
    }
}
