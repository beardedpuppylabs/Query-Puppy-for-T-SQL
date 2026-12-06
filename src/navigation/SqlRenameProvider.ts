import * as vscode from "vscode";
import { DocumentSemanticCache } from "../parser/DocumentSemanticCache.js";
import { planDocumentSemanticRename } from "./DocumentSemanticRename.js";
import { resolveDocumentSemanticNavigationTarget } from "./DocumentSemanticNavigation.js";

/**
 * Native document-local semantic Rename.
 *
 * Only symbols with a canonical declaration-derived identity are renameable.
 * Physical database objects, projection aliases, unresolved or ambiguous
 * occurrences, and cross-document cases fail closed.
 */
export class SqlRenameProvider implements vscode.RenameProvider {
  constructor(
    private readonly documentSemantics = new DocumentSemanticCache(),
  ) {}

  prepareRename(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.ProviderResult<{
    readonly range: vscode.Range;
    readonly placeholder: string;
  } | null> {
    const target = this.target(document, position);
    // `null` rejects the rename. `undefined` would let the editor fall back to the
    // default word range and rename text Query Puppy does not own.
    if (!target) return null;
    const range = target.occurrence.range;
    return {
      range: new vscode.Range(
        document.positionAt(range.start),
        document.positionAt(range.end),
      ),
      placeholder: target.occurrence.symbol.name,
    };
  }

  provideRenameEdits(
    document: vscode.TextDocument,
    position: vscode.Position,
    newName: string,
  ): vscode.ProviderResult<vscode.WorkspaceEdit> {
    const target = this.target(document, position);
    if (!target) return undefined;
    const plan = planDocumentSemanticRename(
      document.getText(),
      target.index,
      target.occurrence.symbol,
      newName,
    );
    if (!plan.ok) {
      void vscode.window.showInformationMessage(
        `Query Puppy cannot rename this symbol: ${plan.reason}.`,
      );
      return undefined;
    }
    const edit = new vscode.WorkspaceEdit();
    for (const rename of plan.edits)
      edit.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(rename.range.start),
          document.positionAt(rename.range.end),
        ),
        rename.text,
      );
    return edit;
  }

  private target(
    document: vscode.TextDocument,
    position: vscode.Position,
  ):
    | {
        readonly index: ReturnType<
          DocumentSemanticCache["get"]
        >["documentLocalSymbols"];
        readonly occurrence: NonNullable<
          ReturnType<typeof resolveDocumentSemanticNavigationTarget>
        >["occurrence"];
      }
    | undefined {
    return resolveDocumentSemanticNavigationTarget(
      this.documentSemantics,
      document.uri.toString(),
      document.version,
      document.getText(),
      document.offsetAt(position),
    );
  }

  closeDocument(uri: vscode.Uri): void {
    this.documentSemantics.delete(uri.toString());
  }
}
