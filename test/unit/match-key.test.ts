import { describe, expect, it } from 'vitest';
import { matchKey } from '../../src/shared/match-key.js';

// Cases from the matching rule in `contracts/channel-api.yaml`. Milestone 3 brings the full
// table both services share.
describe('matchKey', () => {
  it.each([
    ['Café', 'cafe', 'drops accents'],
    ['CAFÉ', 'cafe', 'drops accents on capitals too'],
    ['ΟΔΟΣ', 'οδοσ', 'turns a final sigma into σ'],
    ['Ｌｉｄｌ', 'lidl', 'folds full-width letters to plain ones'],
    ['Eating out', 'eatingout', 'drops spaces'],
    ['ガス', 'ガス', 'keeps marks outside U+0300 to U+036F'],
  ])('%s gives %s: it %s', (name, key) => {
    expect(matchKey(name)).toBe(key);
  });

  it.each([['!!!'], ['🏠']])('%s gives an empty key, because it has no letter or digit', (name) => {
    expect(matchKey(name)).toBe('');
  });
});
