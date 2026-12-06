import { formatColumnRoles } from "../metadata/ColumnRoles.js";
import { friendlyKind } from "../metadata/MetadataModels.js";
import { formatSqlType } from "../metadata/SqlTypeFormatter.js";
import { callableParameterLabel } from "../parser/CallableAnalyzer.js";
import {
  isDeclaredForeignKeyRelationship,
  RelationshipProvenance,
  type HeuristicRelationshipEvidence,
} from "../relationships/RelationshipModels.js";
import type { CompletionCandidate } from "./CompletionCandidate.js";

/**
 * Canonical documentation markdown for one semantic candidate.
 *
 * Completion and editor Hover both consume this builder so the same physical
 * column is described identically in every context.
 */
export function candidateDocumentationMarkdown(
  candidate: CompletionCandidate,
): string {
  let markdown = "";
  if (
    candidate.relationship &&
    isDeclaredForeignKeyRelationship(candidate.relationship)
  ) {
    const relationship = candidate.relationship;
    const foreignKey = relationship.declaredForeignKey;
    markdown += `**${foreignKey.constraintName}**\n\n`;
    markdown += `Foreign key: \`${relationship.source.schema}.${relationship.source.objectName} (${relationship.mappings.map((mapping) => mapping.sourceColumnName).join(", ")})\`  \n→ \`${relationship.target.schema}.${relationship.target.objectName} (${relationship.mappings.map((mapping) => mapping.targetColumnName).join(", ")})\`\n`;
    return markdown;
  }
  if (candidate.relationship) {
    const relationship = candidate.relationship;
    if (relationship.provenance === RelationshipProvenance.LearnedFromQuery)
      return learnedRelationshipDocumentation(relationship);
    if (relationship.provenance === RelationshipProvenance.HeuristicCandidate)
      return heuristicRelationshipDocumentation(relationship);
    const userConfirmed =
      relationship.provenance === RelationshipProvenance.UserConfirmed;
    markdown += `**${userConfirmed ? "User-confirmed relationship" : "Project-defined relationship"}**\n\n`;
    markdown += `${userConfirmed ? "Explicitly saved from a resolved JOIN" : "Project relationship"}: \`${relationship.source.database}.${relationship.source.schema}.${relationship.source.objectName} (${relationship.mappings.map((mapping) => mapping.sourceColumnName).join(", ")})\`  \n→ \`${relationship.target.database}.${relationship.target.schema}.${relationship.target.objectName} (${relationship.mappings.map((mapping) => mapping.targetColumnName).join(", ")})\`\n\nDefined in \`.query-puppy/relationships.json\`. This is not a SQL Server foreign key.\n`;
    return markdown;
  }
  if (candidate.sourceObject)
    markdown += `**${candidate.database ? `${candidate.database}.` : ""}${candidate.sourceObject.schema}.${candidate.sourceObject.name}**\n\n`;
  else if (candidate.database)
    markdown += `Database: **${candidate.database}**\n\n`;
  markdown += `${friendlyKind(candidate.kind)}\n\n`;
  if (candidate.sqlType)
    if (candidate.kind === "column")
      markdown += physicalColumnDocumentation(candidate);
    else
      markdown += `Type: \`${formatSqlType(candidate.sqlType)}\`  \nNullability: **${candidate.nullable ? "NULL" : "NOT NULL"}**${formatColumnRoles(candidate.keyRoles) ? `  \nRoles: **${formatColumnRoles(candidate.keyRoles).replaceAll("·", " · ")}**` : ""}\n`;
  for (const key of candidate.keys ?? []) {
    const label =
      key.kind === "primaryKey"
        ? "Primary key"
        : key.kind === "uniqueConstraint"
          ? "Unique constraint"
          : "Unique index";
    markdown += `\n${label}: **${key.name}** (${key.columns.map((column) => `\`${column.columnName}\``).join(", ")})${key.filtered ? `  \nFilter: \`${key.filterDefinition ?? "filtered"}\`` : ""}\n`;
  }
  for (const relationship of candidate.relationships ?? []) {
    if (!isDeclaredForeignKeyRelationship(relationship)) continue;
    const foreignKey = relationship.declaredForeignKey;
    const outgoing =
      relationship.source.objectId === candidate.sourceObject?.id;
    const mappings = relationship.mappings.map((mapping) =>
      outgoing
        ? `${mapping.sourceColumnName} → ${relationship.target.schema}.${relationship.target.objectName}.${mapping.targetColumnName}`
        : `${relationship.source.schema}.${relationship.source.objectName}.${mapping.sourceColumnName} → ${mapping.targetColumnName}`,
    );
    markdown += `\n${outgoing ? "Foreign key" : "Referenced by"}: **${foreignKey.constraintName}**  \n${mappings.map((mapping) => `- \`${mapping}\``).join("\n")}  \nActions: ON DELETE ${foreignKey.deleteAction}; ON UPDATE ${foreignKey.updateAction}${foreignKey.disabled ? "; disabled" : ""}${foreignKey.notTrusted ? "; not trusted" : ""}\n`;
  }
  if (candidate.parameters?.length) {
    markdown += "Parameters:\n";
    for (const parameter of candidate.parameters)
      markdown += `- \`${callableParameterLabel(parameter)}\`\n`;
  }
  if (candidate.returnType)
    markdown += `\nReturns: \`${formatSqlType(candidate.returnType)}\`\n`;
  if (candidate.kind === "procedure") markdown += "\nReturn status: `int`\n";
  if (candidate.baseObjectName)
    markdown += `\nBase object: \`${candidate.baseObjectName}\`\n`;
  return markdown;
}

function learnedRelationshipDocumentation(
  relationship: import("../relationships/RelationshipModels.js").LearnedFromQueryRelationship,
): string {
  return `**Learned relationship**\n\nRelationship: \`${relationship.source.database}.${relationship.source.schema}.${relationship.source.objectName}\`  \n→ \`${relationship.target.database}.${relationship.target.schema}.${relationship.target.objectName}\`\n\nMappings:\n${relationship.mappings.map((mapping) => `- \`${mapping.sourceColumnName}\` → \`${mapping.targetColumnName}\``).join("\n")}\n\nProvenance: learned from repeated JOIN usage.  \nObserved in **${String(relationship.observationCount)}** resolved JOIN occurrences.  \nConfidence: **StrongEvidence**.\n\nThis is learned Query Puppy relationship evidence, not a SQL Server foreign key.\n`;
}

function heuristicRelationshipDocumentation(
  relationship: import("../relationships/RelationshipModels.js").HeuristicCandidateRelationship,
): string {
  return `**Suggested relationship**\n\nRelationship: \`${relationship.source.database}.${relationship.source.schema}.${relationship.source.objectName}\`  \n→ \`${relationship.target.database}.${relationship.target.schema}.${relationship.target.objectName}\`\n\nMappings:\n${relationship.mappings.map((mapping) => `- \`${mapping.sourceColumnName}\` → \`${mapping.targetColumnName}\``).join("\n")}\n\nEvidence:\n${relationship.evidence.map(heuristicEvidenceDocumentation).join("\n")}\n\nConfidence: **Candidate**.\n\nThis is a heuristic Query Puppy suggestion, not a SQL Server foreign key. Accepting it inserts the predicate only; it does not confirm or persist a relationship.\n`;
}

function heuristicEvidenceDocumentation(
  evidence: HeuristicRelationshipEvidence,
): string {
  if (evidence.kind === "completeTargetKey") {
    const keyKind =
      evidence.keyKind === "primaryKey"
        ? "primary key"
        : evidence.keyKind === "uniqueConstraint"
          ? "unfiltered unique constraint"
          : "unfiltered unique index";
    return `- Target columns form the complete ${keyKind} \`${evidence.keyName}\`.`;
  }
  if (evidence.kind === "compatibleTypes")
    return `- Every source/target mapping has known compatible SQL types (${evidence.mappings.map((mapping) => `\`${mapping.sourceColumnName}\` → \`${mapping.targetColumnName}\`: ${mapping.compatibility}`).join(", ")}).`;
  if (evidence.kind === "targetAwareColumnName")
    return `- \`${evidence.sourceColumnName}\` deterministically combines target name \`${evidence.targetNameForm}\` with target key column \`${evidence.targetColumnName}\` for \`${evidence.targetObjectName}\`.`;
  return `- Same-name context mapping${evidence.mappings.length === 1 ? "" : "s"} ${evidence.mappings.map((mapping) => `\`${mapping.sourceColumnName}\` → \`${mapping.targetColumnName}\``).join(", ")} complete${evidence.mappings.length === 1 ? "s" : ""} the composite target key.`;
}

function physicalColumnDocumentation(candidate: CompletionCandidate): string {
  if (!candidate.sqlType) return "";
  const roles = formatColumnRoles(candidate.keyRoles);
  return `**Column**\n\n${wrapIdentifierForDocumentation(candidate.name)}\n\n**Type:** \`${formatSqlType(candidate.sqlType)}\`\n\n**Nullability:** \`${candidate.nullable ? "NULL" : "NOT NULL"}\`\n\n**Roles:** ${roles ? roles.replaceAll("·", " · ") : "none"}\n`;
}

export function wrapIdentifierForDocumentation(
  identifier: string,
  maxLineLength = 40,
): string {
  if (identifier.length <= maxLineLength) return identifier;
  const parts = identifier.match(
    /[A-Z]+(?=[A-Z][a-z]|\d|$)|[A-Z]?[a-z]+|\d+|[^A-Za-z\d]+/g,
  ) ?? [identifier];
  const lines: string[] = [];
  let line = "";
  for (let part of parts) {
    if (line && line.length + part.length > maxLineLength) {
      lines.push(line);
      line = "";
    }
    while (part.length > maxLineLength) {
      if (line) {
        lines.push(line);
        line = "";
      }
      lines.push(part.slice(0, maxLineLength));
      part = part.slice(maxLineLength);
    }
    line += part;
  }
  if (line) lines.push(line);
  return lines.join("  \n");
}
