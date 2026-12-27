import { matchKey } from './match-key.js';
import { ValidationFailed } from './refusals.js';
import { canBeStoredAsSent } from './stored-text.js';

/**
 * The most characters the name of a Group, a Member, or an Account has, counted as code points,
 * as `char_length` does.
 */
const MAX_NAME_LENGTH = 64;

/** The start of this text, as long as such a name can be. */
export function cutToNameLength(text: string): string {
  return Array.from(text).slice(0, MAX_NAME_LENGTH).join('');
}

/**
 * The match key of a name a User typed for a Group, a Member, or an Account. Throws
 * `ValidationFailed` with `name_invalid` when the name has no letter or digit, is too long, or
 * can't be stored as it was sent.
 */
export function validNameKey(name: string): string {
  const key = matchKey(name);
  if (key === '' || Array.from(name).length > MAX_NAME_LENGTH || !canBeStoredAsSent(name)) {
    throw new ValidationFailed([{ field: 'name', code: 'name_invalid' }]);
  }
  return key;
}
