import type * as vscode from "vscode";
import {isPreviewAvailable, registerSvgPreview} from "./svgPreview";

export function activate(context: vscode.ExtensionContext) {
    registerSvgPreview(context);
    return {isPreviewAvailable};
}

export function deactivate(): void {
    // Disposables registered in `context.subscriptions` are released by VS Code.
}
