import * as vscode from "vscode";
import {MuiIconResolver} from "./muiResolver";
import {SvgPreviewPanel, type PreviewSettings} from "./previewPanel";
import {isSvgFileName, SCRIPT_LANGUAGES, usesMuiSvgIcon} from "./detect";

const CONTEXT_KEY = "pocketknife.svgPreview.available";
const SECTION = "pocketknife.svgPreview";

function config() {
    return vscode.workspace.getConfiguration(SECTION);
}

function settings(): PreviewSettings {
    const configuration = config();
    return {
        includeMuiImports: configuration.get<boolean>("includeMuiIconImports", true),
        followActiveEditor: configuration.get<boolean>("followActiveEditor", true),
        defaultSize: configuration.get<number>("defaultSize", 64),
    };
}

function inIconFolder(document: vscode.TextDocument): boolean {
    const folders = config().get<string[]>("iconFolders", ["**/src/app/assets/icons/**"]);
    return folders.some((pattern) => vscode.languages.match({pattern}, document) > 0);
}

/** The preview is offered for files inside icon folders and files that use SvgIcon/createSvgIcon. */
export function isPreviewAvailable(document: vscode.TextDocument | undefined): boolean {
    if (!document || document.uri.scheme === "output") return false;
    const isScript = SCRIPT_LANGUAGES.has(document.languageId);
    const isSvg = isSvgFileName(document.fileName);
    if (!isScript && !isSvg) return false;
    if (inIconFolder(document)) return true;
    return (
        isScript &&
        config().get<boolean>("detectMuiUsage", true) &&
        usesMuiSvgIcon(document.getText())
    );
}

export function registerSvgPreview(context: vscode.ExtensionContext): void {
    const resolver = new MuiIconResolver();
    let contextTimer: NodeJS.Timeout | undefined;

    const updateContext = () => {
        const editor = vscode.window.activeTextEditor;
        void vscode.commands.executeCommand(
            "setContext",
            CONTEXT_KEY,
            isPreviewAvailable(editor?.document),
        );
    };

    context.subscriptions.push(
        vscode.commands.registerCommand(
            "pocketknife.svgPreview.open",
            (uri?: vscode.Uri) => {
                const editorDocument = vscode.window.activeTextEditor?.document;
                const document =
                    uri && editorDocument?.uri.toString() !== uri.toString()
                        ? vscode.workspace.textDocuments.find(
                              (item) => item.uri.toString() === uri.toString(),
                          )
                        : editorDocument;
                if (!document) {
                    void vscode.window.showInformationMessage(
                        "Open a file with SVG icons to preview them.",
                    );
                    return;
                }
                SvgPreviewPanel.show(context, document, resolver, settings);
            },
        ),
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            updateContext();
            if (editor && isPreviewAvailable(editor.document))
                SvgPreviewPanel.follow(editor.document);
        }),
        vscode.workspace.onDidChangeTextDocument((event) => {
            SvgPreviewPanel.documentChanged(event.document);
            if (event.document !== vscode.window.activeTextEditor?.document) return;
            if (contextTimer) clearTimeout(contextTimer);
            contextTimer = setTimeout(updateContext, 300);
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration(SECTION)) return;
            updateContext();
            SvgPreviewPanel.refresh();
        }),
        {dispose: () => contextTimer && clearTimeout(contextTimer)},
    );
    updateContext();
}
