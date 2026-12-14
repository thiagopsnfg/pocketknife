import type * as vscode from "vscode";
import {registerI18nPreview} from "./i18n";
import {isPreviewAvailable, registerSvgPreview} from "./svgPreview";

export function activate(context: vscode.ExtensionContext) {
    registerSvgPreview(context);
    registerI18nPreview(context);
    return {isPreviewAvailable};
}

export function deactivate(): void {
    // Disposables registered in `context.subscriptions` are released by VS Code.
}
