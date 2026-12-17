/** Postgres's SQLSTATE for `unique_violation`. */
const UNIQUE_VIOLATION = '23505';

/** Whether an error from `pg` is Postgres refusing a row because of this unique constraint. */
export function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, constraint: violated } = error as { code?: unknown; constraint?: unknown };
  return code === UNIQUE_VIOLATION && violated === constraint;
}
