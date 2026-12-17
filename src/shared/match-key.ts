/**
 * A name's match key, from the matching rule in `contracts/channel-api.yaml`. Two names match
 * when their keys are equal. An empty key means the name has no letter or digit. The bot runs
 * the same rule, so both services must give the same key for every name.
 */
export function matchKey(name: string): string {
  return (
    name
      .normalize('NFKD')
      // The Combining Diacritical Marks: the accents of Latin, Greek, and Cyrillic letters.
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replaceAll('ς', 'σ')
      .replace(/[^\p{L}\p{N}\p{M}]/gu, '')
      .normalize('NFC')
  );
}
