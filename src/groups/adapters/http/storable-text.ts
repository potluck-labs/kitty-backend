import { InvalidRequest } from '../../../http/problems.js';
import { canBeStoredAsSent } from '../../../shared/stored-text.js';

/**
 * The text of this body field as sent, for a field whose schema can't say that Postgres refuses
 * some text, and for which the contract has no code. Only a broken Channel sends such text.
 *
 * @param pointer The JSON Pointer of the field in the body.
 */
export function storableText(pointer: string, text: string): string {
  if (!canBeStoredAsSent(text)) {
    throw new InvalidRequest(`${pointer} holds a NUL character or half of a surrogate pair.`);
  }
  return text;
}
