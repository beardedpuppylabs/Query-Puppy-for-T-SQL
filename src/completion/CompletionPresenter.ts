import * as vscode from "vscode";
import { quoteIdentifier } from "../metadata/SqlTypeFormatter.js";
import type { SqlObjectKind } from "../metadata/MetadataModels.js";
import type { CompletionCandidate } from "./CompletionCandidate.js";
import { completionSortText } from "./CompletionSorter.js";
import {
  presentationModel,
  physicalColumnDisplayRow,
  visibleCandidateName,
} from "./PresentationModel.js";
import { candidateDocumentationMarkdown } from "./CandidateDocumentation.js";

const kinds: Record<SqlObjectKind, vscode.CompletionItemKind> = {
  database: vscode.CompletionItemKind.Module,
  schema: vscode.CompletionItemKind.Module,
  table: vscode.CompletionItemKind.Class,
  view: vscode.CompletionItemKind.Interface,
  procedure: vscode.CompletionItemKind.Method,
  scalarFunction: vscode.CompletionItemKind.Function,
  builtinFunction: vscode.CompletionItemKind.Function,
  tableValuedFunction: vscode.CompletionItemKind.Function,
  synonym: vscode.CompletionItemKind.Reference,
  sequence: vscode.CompletionItemKind.Value,
  userType: vscode.CompletionItemKind.TypeParameter,
  column: vscode.CompletionItemKind.Field,
  joinPredicate: vscode.CompletionItemKind.Operator,
  rowSourceAlias: vscode.CompletionItemKind.Reference,
  procedureParameter: vscode.CompletionItemKind.Variable,
  cte: vscode.CompletionItemKind.Struct,
  variable: vscode.CompletionItemKind.Variable,
  tableVariable: vscode.CompletionItemKind.Variable,
  tempTable: vscode.CompletionItemKind.Struct,
  derivedTable: vscode.CompletionItemKind.Struct,
  values: vscode.CompletionItemKind.Struct,
  inserted: vscode.CompletionItemKind.Struct,
  deleted: vscode.CompletionItemKind.Struct,
  keyword: vscode.CompletionItemKind.Keyword,
};
export function presentCandidate(
  candidate: CompletionCandidate,
  replacement: vscode.Range,
  mixed: boolean,
  rank: number,
  separatorCharacter?: string,
): vscode.CompletionItem {
  const model = presentationModel(candidate, mixed);
  const physical = createPhysicalColumnCompletionItem(
    candidate,
    replacement,
    rank,
  );
  if (physical) return physical;
  const label: vscode.CompletionItemLabel = {
    label: visibleCandidateName(candidate),
    ...(model.detail ? { detail: model.detail } : {}),
    ...(model.description ? { description: model.description } : {}),
  };
  const item = new vscode.CompletionItem(label, kinds[candidate.kind]);
  configureCandidateItem(item, candidate, replacement, rank);
  if (candidate.documentation) item.documentation = candidate.documentation;
  if (candidate.kind === "joinPredicate" && separatorCharacter)
    item.additionalTextEdits = [
      vscode.TextEdit.replace(
        new vscode.Range(replacement.start.translate(0, -1), replacement.start),
        `${separatorCharacter} `,
      ),
    ];
  return item;
}

export function createPhysicalColumnCompletionItem(
  candidate: CompletionCandidate,
  replacement: vscode.Range,
  rank: number,
): vscode.CompletionItem | undefined {
  const row = physicalColumnDisplayRow(candidate);
  if (!row) return undefined;
  const item = new vscode.CompletionItem(row, vscode.CompletionItemKind.Field);
  configureCandidateItem(item, candidate, replacement, rank);
  return item;
}

function configureCandidateItem(
  item: vscode.CompletionItem,
  candidate: CompletionCandidate,
  replacement: vscode.Range,
  rank: number,
): void {
  (item as vscode.CompletionItem & { data?: unknown }).data = {
    provider: "query-puppy-for-t-sql",
    semanticKind: candidate.kind,
  };
  item.range = replacement;
  item.insertText = candidate.insertText ?? quoteIdentifier(candidate.name);
  // Semantic contains matching has already selected the candidate set, and the SQL
  // language scope disables the native word-start requirement. filterText therefore
  // mirrors the semantic Contains source so the native Suggest Widget re-filters
  // against exactly the text the semantic layer matched, and physical columns keep
  // their exact identifier.
  item.filterText = candidate.searchText ?? candidate.name;
  item.sortText = completionSortText(rank);
  item.documentation = documentation(candidate);
  if (candidate.triggerSuggest)
    item.command = {
      command: "editor.action.triggerSuggest",
      title: "Suggest schema objects",
    };
  else if (candidate.triggerAliasSuggest)
    item.command = {
      command: "queryPuppyForTSql.triggerAliasSuggest",
      title: "Suggest row-source alias",
    };
}

export function documentation(
  candidate: CompletionCandidate,
): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.supportHtml = false;
  md.appendMarkdown(candidateDocumentationMarkdown(candidate));
  return md;
}
