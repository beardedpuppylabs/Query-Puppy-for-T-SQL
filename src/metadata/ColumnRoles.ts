export type ColumnRole = "PK" | "UQ" | "FK";

/** Canonical role presentation order shared by every consumer. */
export const COLUMN_ROLE_ORDER: readonly ColumnRole[] = ["PK", "UQ", "FK"];

export function formatColumnRoles(
  roles: readonly ColumnRole[] | undefined,
): string {
  return COLUMN_ROLE_ORDER.filter((role) => roles?.includes(role)).join("·");
}
