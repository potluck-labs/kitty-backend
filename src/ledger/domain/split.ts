import type { Id } from '../../shared/ids.js';
import type { Random } from '../../shared/random.js';
import { type FieldError, ValidationFailed } from '../../shared/refusals.js';

/**
 * How one Expense's amount is divided among Members. It keeps the names of the contract's `Split`,
 * because each revision stores it, and the API returns it, in the form it was sent.
 */
export type Split = EqualSplit | ExactSplit | PercentSplit;

export interface EqualSplit {
  readonly kind: 'equal';
  readonly member_ids: readonly Id[];
}

export interface ExactSplit {
  readonly kind: 'exact';
  /** Each `amount` is in cents. */
  readonly shares: readonly { readonly member_id: Id; readonly amount: number }[];
}

export interface PercentSplit {
  readonly kind: 'percent';
  readonly shares: readonly { readonly member_id: Id; readonly percent: number }[];
}

/** One Member's part of a Split, in cents. */
export interface Share {
  readonly memberId: Id;
  readonly amount: number;
}

export interface ExpenseToSplit {
  /** The Expense's amount in cents, above zero. */
  readonly amount: number;
  readonly split: Split;
  /** The current Members of the Expense's Group. */
  readonly memberIds: readonly Id[];
  /** Picks the Members who get a leftover cent. */
  readonly random: Random;
}

/**
 * Checks a Split and computes its Shares, in the order the Split lists the Members. The Shares sum
 * to the amount, and a Member whose Share comes out as zero gets none. A Split that breaks a rule
 * is refused with every field code that applies.
 */
export function computeShares({ amount, split, memberIds, random }: ExpenseToSplit): Share[] {
  const [error, ...otherErrors] = splitErrors(amount, split, memberIds);
  if (error !== undefined) throw new ValidationFailed([error, ...otherErrors]);

  const roundedDown = roundedDownShares(amount, split);
  return withLeftoverCents(roundedDown, amount, random).filter((share) => share.amount !== 0);
}

/** Each code at most once, because every error names the same request field, `split`. */
function splitErrors(amount: number, split: Split, memberIds: readonly Id[]): FieldError[] {
  const listed =
    split.kind === 'equal' ? split.member_ids : split.shares.map((share) => share.member_id);
  const codes: string[] = [];
  if (listed.some((id) => !memberIds.includes(id))) codes.push('member_not_in_group');
  if (new Set(listed).size < listed.length) codes.push('member_listed_twice');
  if (split.kind === 'exact' && !exactSharesAddUp(amount, split)) {
    codes.push('split_does_not_add_up');
  }
  if (split.kind === 'percent') {
    // The sum says nothing until each percentage is valid, so only one of the two is reported.
    if (!split.shares.every((share) => isValidPercent(share.percent))) {
      codes.push('percent_invalid');
    } else if (sum(split.shares.map((share) => hundredths(share.percent))) !== 10_000) {
      codes.push('split_does_not_add_up');
    }
  }
  return codes.map((code) => ({ field: 'split', code }));
}

/**
 * A Share below zero counts as not adding up, even when the sum is right: the contract has no code
 * for it, and it would give another Member a Share above the whole amount.
 */
function exactSharesAddUp(amount: number, split: ExactSplit): boolean {
  const amounts = split.shares.map((share) => share.amount);
  return amounts.every((share) => share >= 0) && sum(amounts) === amount;
}

function isValidPercent(percent: number): boolean {
  // JSON's `33.33` is the double closest to 33.33, and so is 3333 / 100, so this comparison is
  // exact. A percentage with more decimal places is a different double.
  return percent > 0 && hundredths(percent) / 100 === percent;
}

/** A valid percentage as a whole number of hundredths, so `33.34` is 3334. */
function hundredths(percent: number): number {
  return Math.round(percent * 100);
}

/** Each Share before the leftover cents. Exact Shares leave none over. */
function roundedDownShares(amount: number, split: Split): Share[] {
  switch (split.kind) {
    case 'equal':
      return split.member_ids.map((memberId) => ({
        memberId,
        amount: Math.floor(amount / split.member_ids.length),
      }));
    case 'exact':
      return split.shares.map((share) => ({ memberId: share.member_id, amount: share.amount }));
    case 'percent':
      return split.shares.map((share) => ({
        memberId: share.member_id,
        // BigInt division rounds down, and the product stays exact at any amount.
        amount: Number((BigInt(amount) * BigInt(hundredths(share.percent))) / 10_000n),
      }));
  }
}

/**
 * Gives each leftover cent to a different Member, picked at random. Rounding down takes less than
 * a cent from each Share, so there are always fewer leftover cents than Members.
 */
function withLeftoverCents(roundedDown: readonly Share[], amount: number, random: Random): Share[] {
  const leftover = amount - sum(roundedDown.map((share) => share.amount));
  const waiting = [...roundedDown.keys()];
  const picked = new Set<number>();
  while (picked.size < leftover) {
    for (const index of waiting.splice(randomBelow(waiting.length, random), 1)) picked.add(index);
  }
  return roundedDown.map((share, index) =>
    picked.has(index) ? { ...share, amount: share.amount + 1 } : share,
  );
}

const UINT32_COUNT = 2 ** 32;

/** A whole number from 0 up to, but not including, `limit`. Each one is equally likely. */
function randomBelow(limit: number, random: Random): number {
  // The numbers past the last whole multiple of `limit` would make the lowest results more likely,
  // so they are drawn again.
  const usable = UINT32_COUNT - (UINT32_COUNT % limit);
  let drawn: number;
  do {
    drawn = Buffer.from(random.bytes(4)).readUInt32BE();
  } while (drawn >= usable);
  return drawn % limit;
}

function sum(numbers: readonly number[]): number {
  return numbers.reduce((total, number) => total + number, 0);
}
