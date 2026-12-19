import * as path from "node:path";
import * as vscode from "vscode";
import {MuiIconResolver} from "./muiResolver";
import {ModuleResolver} from "../engine/resolve";
import {workspaceModuleHost} from "../workspaceHost";
import {isSvgFileName, SCRIPT_LANGUAGES, usesMuiSvgIcon} from "./detect";
import {
    SvgPreviewPanel,
    type PreviewSettings,
    type PreviewServices,
} from "./previewPanel";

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
    const moduleResolver = new ModuleResolver();
    const services: PreviewServices = {
        muiResolver: new MuiIconResolver(),
        moduleHost: workspaceModuleHost(moduleResolver),
        settings,
    };
    let contextTimer: NodeJS.Timeout | undefined;

    /** The document of `uri` (or the active one), if it is open. */
    const documentFor = (uri?: vscode.Uri) => {
        const editorDocument = vscode.window.activeTextEditor?.document;
        return uri && editorDocument?.uri.toString() !== uri.toString()
            ? vscode.workspace.textDocuments.find(
                  (item) => item.uri.toString() === uri.toString(),
              )
            : editorDocument;
    };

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
                const document = documentFor(uri);
                if (!document) {
                    void vscode.window.showInformationMessage(
                        "Open a file with SVG icons to preview them.",
                    );
                    return;
                }
                SvgPreviewPanel.show(context, {document, scope: "file"}, services);
            },
        ),
        vscode.commands.registerCommand(
            "pocketknife.svgPreview.openFolder",
            async (uri?: vscode.Uri) => {
                // From the explorer: a folder, or a file whose folder is previewed.
                if (uri?.scheme === "file") {
                    let isFolder = false;
                    try {
                        const stat = await vscode.workspace.fs.stat(uri);
                        isFolder = (stat.type & vscode.FileType.Directory) !== 0;
                    } catch {
                        // Missing path: handled as a file below.
                    }
                    const folder = isFolder ? uri.fsPath : path.dirname(uri.fsPath);
                    SvgPreviewPanel.show(
                        context,
                        {document: documentFor(uri), folder, scope: "folder"},
                        services,
                    );
                    return;
                }
                const document = documentFor();
                if (document?.uri.scheme !== "file") {
                    void vscode.window.showInformationMessage(
                        "Open a file of an icon folder to preview all of its icons.",
                    );
                    return;
                }
                SvgPreviewPanel.show(context, {document, scope: "folder"}, services);
            },
        ),
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            updateContext();
            if (editor && isPreviewAvailable(editor.document))
                SvgPreviewPanel.follow(editor.document);
        }),
        vscode.workspace.onDidChangeTextDocument((event) => {
            // Path aliases (`@/...`) come from jsconfig/tsconfig.
            if (/[jt]sconfig\.json$/i.test(event.document.fileName))
                moduleResolver.clear();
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
