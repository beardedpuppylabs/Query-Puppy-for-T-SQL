import * as vscode from "vscode";
import {
  formatFormattingDocument,
  formatFormattingRange,
  DEFAULT_FORMATTING_INDENT_WIDTH,
} from "./SqlFormattingEngine.js";

export interface SqlFormattingProviderOptions {
  readonly log?: (message: string) => void;
}

/**
 * Native formatting consumer for the editor-neutral lossless formatting engine.
 *
 * Only whitespace inside prepared supported units may change. Declined or
 * unsupported regions keep their exact source bytes, and every candidate unit must
 * pass the canonical preservation guard before an edit is returned.
 */
export class SqlFormattingProvider
  implements
    vscode.DocumentFormattingEditProvider,
    vscode.DocumentRangeFormattingEditProvider
{
  constructor(private readonly options: SqlFormattingProviderOptions = {}) {}

  provideDocumentFormattingEdits(
    document: vscode.TextDocument,
    options: vscode.FormattingOptions,
    token: vscode.CancellationToken,
  ): vscode.TextEdit[] | undefined {
    if (token.isCancellationRequested) return undefined;
    const result = formatFormattingDocument(document.getText(), {
      indentWidth: resolveIndentWidth(document, options),
    });
    if (!result.ok) {
      this.options.log?.(`formatting declined: ${result.reason}`);
      return undefined;
    }
    for (const skipped of result.skipped)
      this.options.log?.(
        `formatting skipped unit ${String(skipped.range.start)}-${String(skipped.range.end)}: ${skipped.reason}`,
      );
    return result.edits.map((edit) => textEdit(document, edit));
  }

  provideDocumentRangeFormattingEdits(
    document: vscode.TextDocument,
    range: vscode.Range,
    options: vscode.FormattingOptions,
    token: vscode.CancellationToken,
  ): vscode.TextEdit[] | undefined {
    if (token.isCancellationRequested) return undefined;
    const result = formatFormattingRange(
      document.getText(),
      {
        start: document.offsetAt(range.start),
        end: document.offsetAt(range.end),
      },
      { indentWidth: resolveIndentWidth(document, options) },
    );
    if (!result.ok) {
      this.options.log?.(`range formatting declined: ${result.reason}`);
      return undefined;
    }
    return result.edits.map((edit) => textEdit(document, edit));
  }
}

const resolveIndentWidth = (
  document: vscode.TextDocument,
  options: vscode.FormattingOptions,
): number => {
  const configured =
    vscode.workspace
      .getConfiguration("queryPuppyForTSql.formatting", document.uri)
      .get<number>("indentWidth") ?? DEFAULT_FORMATTING_INDENT_WIDTH;
  if (Number.isInteger(configured) && configured >= 1 && configured <= 16)
    return configured;
  return options.insertSpaces
    ? options.tabSize
    : DEFAULT_FORMATTING_INDENT_WIDTH;
};

const textEdit = (
  document: vscode.TextDocument,
  edit: {
    readonly range: { readonly start: number; readonly end: number };
    readonly text: string;
  },
): vscode.TextEdit =>
  vscode.TextEdit.replace(
    new vscode.Range(
      document.positionAt(edit.range.start),
      document.positionAt(edit.range.end),
    ),
    edit.text,
  );
