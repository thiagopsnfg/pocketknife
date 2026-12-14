import * as vscode from "vscode";
import {inlineText} from "./text";
import type {I18nController} from "./controller";

const FOREGROUND = new vscode.ThemeColor("pocketknife.i18nTranslationForeground");
const BACKGROUND = new vscode.ThemeColor("pocketknife.i18nTranslationBackground");
const ANNOTATION = new vscode.ThemeColor("pocketknife.i18nAnnotationForeground");

/**
 * Renders translations in the editor:
 * - fold: the whole call is hidden and replaced by its translation (IntelliJ / Android Studio style);
 *   lines with the cursor show the code again, with the translation as an annotation;
 * - annotation: the translation is shown after the call, as ghost text.
 */
export class I18nDecorations implements vscode.Disposable {
    // CSS injection: the only way to visually collapse text with the decorations API.
    private readonly hidden = vscode.window.createTextEditorDecorationType({
        textDecoration: "none; display: none;",
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    private readonly folded = vscode.window.createTextEditorDecorationType({
        before: {
            color: FOREGROUND,
            backgroundColor: BACKGROUND,
            textDecoration: "none; border-radius: 3px; padding: 0 2px;",
        },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });
    private readonly annotation = vscode.window.createTextEditorDecorationType({
        after: {
            color: ANNOTATION,
            fontStyle: "italic",
            margin: "0 0 0 1ch",
        },
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
    });

    constructor(private readonly controller: I18nController) {}

    /** `onlyIfFresh` skips documents edited since the last analysis (they are re-rendered once the edit settles). */
    render(editor: vscode.TextEditor, onlyIfFresh = false): void {
        if (onlyIfFresh && !this.controller.isFresh(editor.document)) return;
        const settings = this.controller.current;
        const analysis = this.controller.analyze(editor.document);
        if (!analysis || settings.inline === "off") {
            this.clear(editor);
            return;
        }
        const {catalog} = analysis;
        const locale = this.controller.localeFor(catalog);
        const realm = this.controller.realmFor(catalog);
        const document = editor.document;
        const cursorLines = new Set<number>();
        for (const selection of editor.selections) {
            for (let line = selection.start.line; line <= selection.end.line; line++)
                cursorLines.add(line);
        }

        const hidden: vscode.DecorationOptions[] = [];
        const folded: vscode.DecorationOptions[] = [];
        const annotations: vscode.DecorationOptions[] = [];
        // End offset of the last rendered call: calls nested in it (`entity: i18n("x")`) are
        // already part of its translation.
        let renderedUntil = -1;
        for (const call of analysis.calls) {
            if (!call.key || call.start < renderedUntil) continue;
            const translation = analysis.translate(call, locale, realm);
            if (translation?.status !== "ok") continue;
            renderedUntil = call.end;
            const start = document.positionAt(call.start);
            const end = document.positionAt(call.end);
            const singleLine = start.line === end.line;
            const revealed = cursorLines.has(start.line) || cursorLines.has(end.line);
            const text = `"${inlineText(translation.text, settings.maxLength)}"`;
            if (settings.inline === "fold" && singleLine && !revealed) {
                hidden.push({range: new vscode.Range(start, end)});
                folded.push({
                    range: new vscode.Range(start, start),
                    renderOptions: {before: {contentText: text}},
                });
            } else if (singleLine) {
                if (revealed || settings.inline === "annotation")
                    annotations.push(this.annotationAt(end, text));
            } else {
                // Multi-line calls cannot be collapsed: annotate the line holding the key.
                annotations.push(
                    this.annotationAt(document.lineAt(start.line).range.end, text),
                );
            }
        }
        editor.setDecorations(this.hidden, hidden);
        editor.setDecorations(this.folded, folded);
        editor.setDecorations(this.annotation, dedupeAnnotations(annotations));
    }

    clear(editor: vscode.TextEditor): void {
        editor.setDecorations(this.hidden, []);
        editor.setDecorations(this.folded, []);
        editor.setDecorations(this.annotation, []);
    }

    private annotationAt(
        position: vscode.Position,
        text: string,
    ): vscode.DecorationOptions {
        return {
            range: new vscode.Range(position, position),
            renderOptions: {after: {contentText: text}},
        };
    }

    dispose(): void {
        this.hidden.dispose();
        this.folded.dispose();
        this.annotation.dispose();
    }
}

/** Several annotations at the same position (multi-line calls on one line) are joined. */
function dedupeAnnotations(
    items: vscode.DecorationOptions[],
): vscode.DecorationOptions[] {
    const byPosition = new Map<string, vscode.DecorationOptions>();
    for (const item of items) {
        const key = `${item.range.start.line}:${item.range.start.character}`;
        const existing = byPosition.get(key);
        const text = item.renderOptions?.after?.contentText ?? "";
        if (existing?.renderOptions?.after) {
            existing.renderOptions.after.contentText = `${existing.renderOptions.after.contentText} · ${text}`;
        } else {
            byPosition.set(key, item);
        }
    }
    return [...byPosition.values()];
}
