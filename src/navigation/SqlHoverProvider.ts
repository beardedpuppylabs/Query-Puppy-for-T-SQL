import * as vscode from "vscode";
import type {
  ConnectionContextResolver,
  MetadataBackend,
} from "../backend/MetadataBackend.js";
import type { MetadataLoader } from "../metadata/MetadataLoader.js";
import type { MetadataCache } from "../metadata/MetadataCache.js";
import { CompletionScopeResolver } from "../completion/CompletionScopeResolver.js";
import type { CompletionScope } from "../completion/CandidateFactory.js";
import { candidateDocumentationMarkdown } from "../completion/CandidateDocumentation.js";
import { DocumentSemanticCache } from "../parser/DocumentSemanticCache.js";
import { resolveSqlContext } from "../parser/SqlContextResolver.js";
import { resolveDocumentSemanticNavigationTarget } from "./DocumentSemanticNavigation.js";
import { localVariableSemanticDescription } from "./DocumentSymbolPresentation.js";
import { resolveSemanticHoverTarget } from "./SemanticHover.js";
import type { WorkspaceProjectRelationships } from "../relationships/WorkspaceProjectRelationships.js";
import type { WorkspaceLearnedRelationshipEvidence } from "../relationships/WorkspaceLearnedRelationshipEvidence.js";

export class SqlHoverProvider implements vscode.HoverProvider {
  private readonly scopes: CompletionScopeResolver | undefined;
  /**
   * Catalog-backed Hover keeps its own cache so hover analysis cannot evict the
   * document-local navigation entries shared by Definition/References/Highlights.
   */
  private readonly hoverSemantics = new DocumentSemanticCache();
  private testScope: CompletionScope | undefined;

  constructor(
    private readonly documentSemantics = new DocumentSemanticCache(),
    private readonly connections?: ConnectionContextResolver,
    backend?: MetadataBackend,
    loader?: MetadataLoader,
    cache?: MetadataCache,
    onError?: (key: string, error: unknown) => void,
    private readonly projectRelationships?: WorkspaceProjectRelationships,
    private readonly learnedRelationshipEvidence?: WorkspaceLearnedRelationshipEvidence,
  ) {
    this.scopes =
      backend && loader && cache
        ? new CompletionScopeResolver(
            backend,
            loader,
            cache,
            onError ?? (() => undefined),
          )
        : undefined;
  }

  setTestScope(scope: CompletionScope): void {
    this.testScope = scope;
  }

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Hover | undefined> {
    const sql = document.getText();
    const offset = document.offsetAt(position);
    const target = resolveDocumentSemanticNavigationTarget(
      this.documentSemantics,
      document.uri.toString(),
      document.version,
      sql,
      offset,
    );
    if (target?.occurrence.symbol.kind === "localVariable") {
      const contents = new vscode.MarkdownString();
      contents.appendText(
        localVariableSemanticDescription(target.occurrence.symbol, sql),
      );
      const occurrence = target.occurrence.range;
      return new vscode.Hover(
        contents,
        new vscode.Range(
          document.positionAt(occurrence.start),
          document.positionAt(occurrence.end),
        ),
      );
    }

    let scope = await this.resolveScope(document, offset);
    if (!scope) return undefined;
    try {
      if (!this.testScope && this.projectRelationships)
        scope = await this.projectRelationships.apply(document, scope);
      if (!this.testScope && this.learnedRelationshipEvidence)
        scope = await this.learnedRelationshipEvidence.applyCandidates(
          document,
          scope,
        );
    } catch {
      return undefined;
    }
    const context = resolveSqlContext(sql, offset);
    const model = this.hoverSemantics.get(
      document.uri.toString(),
      document.version,
      context.sql,
      context.cursor,
      scope,
    );
    const semantic = resolveSemanticHoverTarget(sql, offset, model, scope);
    if (!semantic) return undefined;
    const markdown = new vscode.MarkdownString();
    markdown.supportHtml = false;
    markdown.appendMarkdown(candidateDocumentationMarkdown(semantic.candidate));
    return new vscode.Hover(
      markdown,
      new vscode.Range(
        document.positionAt(semantic.range.start),
        document.positionAt(semantic.range.end),
      ),
    );
  }

  private async resolveScope(
    document: vscode.TextDocument,
    offset: number,
  ): Promise<CompletionScope | undefined> {
    if (this.testScope) return this.testScope;
    if (!this.scopes || !this.connections) return undefined;
    try {
      const active = await this.connections.active();
      if (!active) return undefined;
      return await this.scopes.resolve(
        active,
        resolveSqlContext(document.getText(), offset),
      );
    } catch {
      return undefined;
    }
  }
}
