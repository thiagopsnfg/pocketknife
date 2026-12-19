import * as fs from "node:fs";
import * as vscode from "vscode";
import type {ModuleHost} from "./engine/modules";
import type {ModuleResolver} from "./engine/resolve";

/** Reads project modules for the static evaluator: open (possibly unsaved) editors win over the disk. */
export function workspaceModuleHost(resolver: ModuleResolver): ModuleHost {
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
        resolve: (source: string, fromFile: string) => resolver.resolve(source, fromFile),
    };
}
