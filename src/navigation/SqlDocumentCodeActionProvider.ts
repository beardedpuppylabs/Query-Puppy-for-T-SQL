import * as vscode from "vscode";
import {
  collectHighConfidenceDocumentIssues,
  type DocumentSemanticIssue,
} from "../parser/DocumentSemanticDiagnostics.js";
import {
  DUPLICATE_ALIAS_DIAGNOSTIC_CODE,
  planDuplicateAliasQuickFix,
} from "./DocumentSemanticQuickFix.js";

const DIAGNOSTIC_SOURCE = "Query Puppy";

const overlaps = (
  left: { readonly start: number; readonly end: number },
  right: { readonly start: number; readonly end: number },
): boolean => left.start < right.end && right.start < left.end;

/**
 * Native Quick Fix consumer for Query Puppy's document-local diagnostics.
 *
 * Only fixes that are provably safe are offered. Every edit reuses the canonical
 * document-local symbol identity and the shared rename planner.
 */
export class SqlDocumentCodeActionProvider
  implements vscode.CodeActionProvider
{
  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
  ): vscode.CodeAction[] {
    if (document.languageId !== "sql") return [];
    const sql = document.getText();
    const requested = {
      start: document.offsetAt(range.start),
      end: document.offsetAt(range.end),
    };
    const actions: vscode.CodeAction[] = [];
    for (const issue of collectHighConfidenceDocumentIssues(sql)) {
      if (issue.code !== DUPLICATE_ALIAS_DIAGNOSTIC_CODE) continue;
      if (!overlaps(issue.range, requested)) continue;
      const action = this.quickFix(document, sql, issue);
      if (action) actions.push(action);
    }
    return actions;
  }

  private quickFix(
    document: vscode.TextDocument,
    sql: string,
    issue: DocumentSemanticIssue,
  ): vscode.CodeAction | undefined {
    const fix = planDuplicateAliasQuickFix(sql, issue.range);
    if (!fix) return undefined;
    const edit = new vscode.WorkspaceEdit();
    for (const rename of fix.edits)
      edit.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(rename.range.start),
          document.positionAt(rename.range.end),
        ),
        rename.text,
      );
    const action = new vscode.CodeAction(
      fix.title,
      vscode.CodeActionKind.QuickFix,
    );
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(
        document.positionAt(issue.range.start),
        document.positionAt(issue.range.end),
      ),
      issue.message,
      vscode.DiagnosticSeverity.Error,
    );
    diagnostic.source = DIAGNOSTIC_SOURCE;
    diagnostic.code = issue.code;
    action.diagnostics = [diagnostic];
    action.edit = edit;
    action.isPreferred = true;
    return action;
  }
}
