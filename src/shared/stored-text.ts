/**
 * Whether Postgres can store this text unchanged. It refuses a NUL character, and half of a
 * surrogate pair turns into U+FFFD on the way there. JSON can carry both.
 */
export function canBeStoredAsSent(text: string): boolean {
  return !text.includes('\u0000') && text.isWellFormed();
}
