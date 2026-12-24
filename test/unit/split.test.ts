import { describe, expect, it } from 'vitest';
import { computeShares, type Split } from '../../src/ledger/domain/split.js';
import type { Id } from '../../src/shared/ids.js';
import type { Random } from '../../src/shared/random.js';
import { type FieldError, ValidationFailed } from '../../src/shared/refusals.js';

const ANA = '01a28371-c100-7000-8000-00000000000a';
const BEN = '01a28371-c100-7000-8000-00000000000b';
const CARA = '01a28371-c100-7000-8000-00000000000c';
const STRANGER = '01a28371-c100-7000-8000-00000000000d';

const GROUP = [ANA, BEN, CARA];

/** A random source whose bytes are all the same, call after call. */
function fixedRandom(byte: number): Random {
  return { bytes: (length) => new Uint8Array(length).fill(byte) };
}

describe('an equal split', () => {
  const split = { kind: 'equal', member_ids: [ANA, BEN, CARA] } as const;

  it('gives every Member the same Share when the amount divides evenly', () => {
    const shares = computeShares({
      amount: 3690,
      split,
      groupMemberIds: GROUP,
      random: fixedRandom(0),
    });

    expect(shares).toEqual([
      { memberId: ANA, amount: 1230 },
      { memberId: BEN, amount: 1230 },
      { memberId: CARA, amount: 1230 },
    ]);
  });

  it.each([
    [0, [34, 33, 33]],
    [1, [33, 34, 33]],
    [2, [33, 33, 34]],
  ])('gives the leftover cent to the Member the random source picks (%i)', (byte, amounts) => {
    const shares = computeShares({
      amount: 100,
      split,
      groupMemberIds: GROUP,
      random: fixedRandom(byte),
    });

    expect(shares.map((share) => share.amount)).toEqual(amounts);
  });

  it.each([
    [0, [34, 34, 33]],
    [1, [33, 34, 34]],
    [2, [34, 33, 34]],
  ])('gives two leftover cents to two different Members (%i)', (byte, amounts) => {
    const shares = computeShares({
      amount: 101,
      split,
      groupMemberIds: GROUP,
      random: fixedRandom(byte),
    });

    expect(shares.map((share) => share.amount)).toEqual(amounts);
  });

  it('draws again when a random number would favour some Members', () => {
    // The highest numbers don't divide evenly among seven Members, so using one would give some
    // Members a slightly better chance.
    const seven = Array.from({ length: 7 }, (_, index) => `member-${String(index)}`);
    let draws = 0;
    const random: Random = {
      bytes: (length) => new Uint8Array(length).fill(draws++ === 0 ? 0xff : 0),
    };

    const shares = computeShares({
      amount: 1,
      split: { kind: 'equal', member_ids: seven },
      groupMemberIds: seven,
      random,
    });

    expect(shares).toEqual([{ memberId: 'member-0', amount: 1 }]);
    expect(draws).toBe(2);
  });
});

describe('a percent split', () => {
  it('gives each Member their percentage of the amount', () => {
    const shares = computeShares({
      amount: 5000,
      split: {
        kind: 'percent',
        shares: [
          { member_id: ANA, percent: 60 },
          { member_id: BEN, percent: 40 },
        ],
      },
      groupMemberIds: GROUP,
      random: fixedRandom(0),
    });

    expect(shares).toEqual([
      { memberId: ANA, amount: 3000 },
      { memberId: BEN, amount: 2000 },
    ]);
  });

  it.each([
    // 33.34, 33.33, and 33.33 cents: each is 33 rounded down, and one cent is left over.
    { amount: 100, percents: [33.34, 33.33, 33.33], byte: 0, expected: [34, 33, 33] },
    { amount: 100, percents: [33.34, 33.33, 33.33], byte: 2, expected: [33, 33, 34] },
    // In floating point 0.07 * 100 is more than 7, and 0.03 / 100 * 10000 is less than 3.
    { amount: 10000, percents: [0.07, 0.03, 99.9], byte: 0, expected: [7, 3, 9990] },
    // In floating point these don't add up to 100.
    { amount: 10000, percents: [0.01, 65.4, 34.59], byte: 0, expected: [1, 6540, 3459] },
    // The largest amount in the contract. The exact parts end in .6666, .6667, and .6667.
    {
      amount: 99_999_999_999,
      percents: [33.34, 33.33, 33.33],
      byte: 0,
      expected: [33_340_000_000, 33_330_000_000, 33_329_999_999],
    },
  ])('splits $amount by $percents to the cent', ({ amount, percents, byte, expected }) => {
    const [ana = 0, ben = 0, cara = 0] = percents;

    const shares = computeShares({
      amount,
      split: {
        kind: 'percent',
        shares: [
          { member_id: ANA, percent: ana },
          { member_id: BEN, percent: ben },
          { member_id: CARA, percent: cara },
        ],
      },
      groupMemberIds: GROUP,
      random: fixedRandom(byte),
    });

    expect(shares.map((share) => share.amount)).toEqual(expected);
  });

  it('leaves out a Member whose Share is zero', () => {
    const shares = computeShares({
      amount: 100,
      split: {
        kind: 'percent',
        shares: [
          { member_id: ANA, percent: 99.5 },
          { member_id: BEN, percent: 0.5 },
        ],
      },
      groupMemberIds: GROUP,
      random: fixedRandom(0),
    });

    expect(shares).toEqual([{ memberId: ANA, amount: 100 }]);
  });
});

describe('an exact split', () => {
  it('uses the Shares as sent and leaves out a Member whose Share is zero', () => {
    const shares = computeShares({
      amount: 3690,
      split: {
        kind: 'exact',
        shares: [
          { member_id: ANA, amount: 2000 },
          { member_id: BEN, amount: 1690 },
          { member_id: CARA, amount: 0 },
        ],
      },
      groupMemberIds: GROUP,
      random: fixedRandom(0),
    });

    expect(shares).toEqual([
      { memberId: ANA, amount: 2000 },
      { memberId: BEN, amount: 1690 },
    ]);
  });
});

describe('a split with one Member', () => {
  it.each<Split>([
    { kind: 'equal', member_ids: [ANA] },
    { kind: 'exact', shares: [{ member_id: ANA, amount: 3691 }] },
    { kind: 'percent', shares: [{ member_id: ANA, percent: 100 }] },
  ])('gives them the whole amount ($kind)', (split) => {
    const shares = computeShares({
      amount: 3691,
      split,
      groupMemberIds: [ANA],
      random: fixedRandom(0),
    });

    expect(shares).toEqual([{ memberId: ANA, amount: 3691 }]);
  });
});

describe('a refused split', () => {
  /** Fails the test when a Split that should be refused reaches the draw of a leftover cent. */
  const noRandom: Random = {
    bytes: () => {
      throw new Error('A refused Split draws no random number.');
    },
  };

  /** The field errors a Split of 3690 cents in the Group is refused with. */
  function errorsOf(split: Split): readonly FieldError[] {
    try {
      computeShares({ amount: 3690, split, groupMemberIds: GROUP, random: noRandom });
    } catch (error) {
      if (error instanceof ValidationFailed) return error.errors;
      throw error;
    }
    throw new Error('The Split was not refused.');
  }

  const exact = (...shares: [Id, number][]): Split => ({
    kind: 'exact',
    shares: shares.map(([member_id, amount]) => ({ member_id, amount })),
  });
  const percent = (...shares: [Id, number][]): Split => ({
    kind: 'percent',
    shares: shares.map(([member_id, percent]) => ({ member_id, percent })),
  });

  it.each<Split>([
    { kind: 'equal', member_ids: [ANA, STRANGER] },
    exact([ANA, 2000], [STRANGER, 1690]),
    percent([ANA, 60], [STRANGER, 40]),
  ])('gets `member_not_in_group` for someone outside the Group ($kind)', (split) => {
    expect(errorsOf(split)).toEqual([{ field: 'split', code: 'member_not_in_group' }]);
  });

  it.each<Split>([
    { kind: 'equal', member_ids: [ANA, BEN, ANA] },
    exact([ANA, 2000], [ANA, 1690]),
    percent([ANA, 60], [ANA, 40]),
  ])('gets `member_listed_twice` for a repeated Member ($kind)', (split) => {
    expect(errorsOf(split)).toEqual([{ field: 'split', code: 'member_listed_twice' }]);
  });

  it.each([0, -40, 33.333, 0.001, 1e-7])('gets `percent_invalid` for %d percent', (invalid) => {
    const rest = 100 - invalid;

    expect(errorsOf(percent([ANA, invalid], [BEN, rest]))).toEqual([
      { field: 'split', code: 'percent_invalid' },
    ]);
  });

  it.each<[string, Split]>([
    ['exact Shares a cent below the amount', exact([ANA, 2000], [BEN, 1689])],
    ['exact Shares a cent above the amount', exact([ANA, 2000], [BEN, 1691])],
    ['percentages just below 100', percent([ANA, 33.33], [BEN, 33.33], [CARA, 33.33])],
    ['percentages just above 100', percent([ANA, 60], [BEN, 40.01])],
    // The sum is right, but a part of an amount can't be below zero.
    ['an exact Share below zero', exact([ANA, 3790], [BEN, -100])],
  ])('gets `split_does_not_add_up` for %s', (_reason, split) => {
    expect(errorsOf(split)).toEqual([{ field: 'split', code: 'split_does_not_add_up' }]);
  });

  it.each<Split>([{ kind: 'equal', member_ids: [] }, exact(), percent()])(
    'gets `split_does_not_add_up` when it names nobody ($kind)',
    (split) => {
      expect(errorsOf(split)).toEqual([{ field: 'split', code: 'split_does_not_add_up' }]);
    },
  );

  it.each<[string, string, Split]>([
    [
      'member_not_in_group',
      'before every other code',
      percent([ANA, 33.333], [STRANGER, 33.333], [STRANGER, 33.333]),
    ],
    [
      'member_listed_twice',
      'before the checks of the percentages',
      percent([ANA, 33.333], [ANA, 33.333]),
    ],
    ['member_listed_twice', 'before the check of the sum', exact([ANA, 1000], [ANA, 1000])],
    ['percent_invalid', 'before the check of the sum', percent([ANA, 33.333], [BEN, 33.333])],
  ])('gets only `%s`, %s', (code, _order, split) => {
    expect(errorsOf(split)).toEqual([{ field: 'split', code }]);
  });
});
