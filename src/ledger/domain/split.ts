import type { Id } from '../../shared/ids.js';
import type { Random } from '../../shared/random.js';
import { ValidationFailed } from '../../shared/refusals.js';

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
  readonly groupMemberIds: readonly Id[];
  /** Picks the Members who get a leftover cent. */
  readonly random: Random;
}

/**
 * Checks a Split and computes its Shares, in the order the Split lists the Members. The Shares sum
 * to the amount, and a Member whose Share comes out as zero gets none. A Split that breaks a rule
 * is refused with the first field code that applies.
 */
export function computeShares({ amount, split, groupMemberIds, random }: ExpenseToSplit): Share[] {
  const code = splitErrorCode(amount, split, groupMemberIds);
  if (code !== null) throw new ValidationFailed([{ field: 'split', code }]);

  const roundedDown = roundedDownShares(amount, split);
  return withLeftoverCents(roundedDown, amount, random).filter((share) => share.amount !== 0);
}

/**
 * The first field code that applies, or `null` for a valid Split. Only one, because every code names
 * the field `split`, and the contract has one item for each field that failed. It is `null` and not
 * `undefined` so that a kind with no case below fails the type check.
 */
export function splitErrorCode(
  amount: number,
  split: Split,
  groupMemberIds: readonly Id[],
): string | null {
  const listed = splitMemberIds(split);
  if (listed.some((id) => !groupMemberIds.includes(id))) return 'member_not_in_group';
  if (new Set(listed).size < listed.length) return 'member_listed_twice';
  switch (split.kind) {
    case 'equal':
      // With nobody to divide it among, the amount is left over.
      return listed.length > 0 ? null : 'split_does_not_add_up';
    case 'exact':
      return exactSharesAddUp(amount, split) ? null : 'split_does_not_add_up';
    case 'percent': {
      const percents = split.shares.map((share) => share.percent);
      if (!percents.every(isValidPercent)) return 'percent_invalid';
      return sum(percents.map(hundredths)) === 10_000 ? null : 'split_does_not_add_up';
    }
  }
}

/** The Members that a Split lists, in its order. */
export function splitMemberIds(split: Split): readonly Id[] {
  return split.kind === 'equal' ? split.member_ids : split.shares.map((share) => share.member_id);
}

/**
 * Whether both divide an amount in the same way: the same kind, the same Members, and the same
 * number for each, in any order. Both are valid, so neither lists a Member twice.
 */
export function isSameSplit(one: Split, other: Split): boolean {
  const [ones, others] = [numbersOf(one), numbersOf(other)];
  return (
    one.kind === other.kind &&
    ones.size === others.size &&
    [...ones].every(([memberId, number]) => others.get(memberId) === number)
  );
}

/** The number of each Member: an amount, a percentage, or `null` in an equal Split. */
function numbersOf(split: Split): Map<Id, number | null> {
  switch (split.kind) {
    case 'equal':
      return new Map(split.member_ids.map((id) => [id, null]));
    case 'exact':
      return new Map(split.shares.map(({ member_id, amount }) => [member_id, amount]));
    case 'percent':
      return new Map(split.shares.map(({ member_id, percent }) => [member_id, percent]));
  }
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
