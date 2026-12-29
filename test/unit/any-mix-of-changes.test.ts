import { expect, it } from 'vitest';
import type { TransactionEdit } from '../../src/ledger/application/edit-transaction.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { NotPermitted } from '../../src/shared/refusals.js';
import { balanceSums, bookSums } from '../support/postings-by-book.js';
import { AFTER_OPENING, BEFORE_OPENING, usersWhoEdit } from '../support/users-who-edit.js';

/** Whose Book holds what this Member owes and is owed. */
const OWNER_OF: Record<string, string> = {
  'ana-in-trip': 'ana',
  'ben-in-trip': 'ben',
  'dan-in-trip': 'dan',
  'ana-in-home': 'ana',
  'dad-in-home': 'dad-in-home',
};

/** The two Groups where the money moves. */
const PLACES = [
  {
    groupId: 'trip',
    categoryId: 'trip-groceries',
    members: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'],
  },
  { groupId: 'home', categoryId: 'home-rent', members: ['ana-in-home', 'dad-in-home'] },
];

const KINDS = ['expense', 'loan', 'settlement', 'income', 'transfer'] as const;

/** A Transaction that isn't deleted. */
interface Live {
  readonly id: string;
  readonly kind: (typeof KINDS)[number];
  readonly place: (typeof PLACES)[number];
  revision: number;
}

it.each([1, 2, 3])(
  "recording, editing, and deleting every kind keeps each person's Postings at zero, and the two Books of each pair mirrored, in mix %i",
  async (seed) => {
    const world = await usersWhoEdit();
    const { books, transactions } = world;
    const pick = pickerFrom(seed);
    let live: Live[] = [];
    const reached = { revision: 0, deletes: 0 };
    for (let step = 0; step < 300; step++) {
      const old = live.length > 5 && pick([true, true, false]) ? pick(live) : undefined;
      const kind = old?.kind ?? pick(KINDS);
      const place = old?.place ?? pick(PLACES);
      const { userId, fields } = pickFields(pick, kind, place);
      if (old === undefined) {
        live.push({ id: await record(world, userId, fields), kind, place, revision: 1 });
        continue;
      }
      const { id: transactionId, revision } = old;
      const change = { userId, transactionId, revision, channel: 'telegram' } as const;
      try {
        if (pick([true, false, false, false, false, false])) {
          await world.deleteTransaction.execute(change);
          live = live.filter((one) => one !== old);
          reached.deletes++;
        } else {
          await world.editTransaction.execute({ ...change, edit: fields });
          reached.revision = Math.max(reached.revision, ++old.revision);
        }
      } catch (error) {
        // The sender may not change this one.
        if (!(error instanceof NotPermitted)) throw error;
      }
    }

    // The mix has enough of each change to say something.
    expect(reached.revision).toBeGreaterThan(3);
    expect(reached.deletes).toBeGreaterThan(5);
    const revisions = transactions.allRevisions().map((revision) => ({ revision }));
    for (const revision of revisions) {
      for (const sum of Object.values(bookSums(books, revision))) expect(sum).toBe(0);
    }
    const balances = balanceSums(books, revisions);
    const mirrored = Object.entries(balances).map(([key, sum]) => {
      const [owner, kind, otherMemberId = ''] = key.split(/:? /);
      const own = Object.keys(OWNER_OF).find(
        (id) => OWNER_OF[id] === owner && id.split('-in-')[1] === otherMemberId.split('-in-')[1],
      );
      return [`${OWNER_OF[otherMemberId] ?? ''}: ${kind ?? ''} ${own ?? ''}`, 0 - sum];
    });
    // Three pairs in one Group and one in the other, each with both balances in two Books.
    expect(Object.keys(balances)).toHaveLength(16);
    expect(Object.fromEntries(mirrored)).toEqual(balances);
  },
);

/** A sender, and what they send for this kind. A Loan or a Settlement always has them on a side. */
function pickFields(
  pick: ReturnType<typeof pickerFrom>,
  kind: Live['kind'],
  { groupId, categoryId, members }: Live['place'],
): { userId: string; fields: TransactionEdit } {
  const common = {
    amount: pick([1, 100, 1000, 4567]),
    note: null,
    happenedAt: pick([undefined, BEFORE_OPENING, AFTER_OPENING]),
  };
  if (kind === 'income') {
    return { userId: 'ana', fields: { kind, ...common, accountId: pick([undefined, 'cash']) } };
  }
  if (kind === 'transfer') {
    const [fromAccountId, toAccountId] = pick([
      ['bank', 'cash'],
      ['cash', 'bank'],
    ] as const);
    return { userId: 'ana', fields: { kind, ...common, fromAccountId, toAccountId } };
  }
  const own = pick(members.filter((id) => id !== 'dad-in-home'));
  const userId = OWNER_OF[own] ?? '';
  const accountId = userId === 'ana' ? pick([undefined, 'bank', 'cash']) : undefined;
  if (kind === 'expense') {
    const payerMemberId = pick(members);
    const split = { kind: 'equal' as const, member_ids: members.slice(pick([0, 1])) };
    const facts = { groupId, categoryId, payerMemberId, split, merchant: null };
    const named = payerMemberId === own ? accountId : undefined;
    return { userId, fields: { kind, ...common, ...facts, accountId: named } };
  }
  const other = pick(members.filter((id) => id !== own));
  const [from, to] = pick([
    [own, other],
    [other, own],
  ] as const);
  const between = { ...common, groupId, accountId };
  return {
    userId,
    fields:
      kind === 'loan'
        ? { kind, ...between, lenderMemberId: from, borrowerMemberId: to }
        : {
            kind,
            ...between,
            payerMemberId: from,
            payeeMemberId: to,
            balance: pick(['shared', 'loan'] as const),
          },
  };
}

/** Records a Transaction with the use case of its kind, and gives its id. */
async function record(
  world: Awaited<ReturnType<typeof usersWhoEdit>>,
  userId: string,
  fields: TransactionEdit,
): Promise<string> {
  const { users, books, transactions, getTransaction, unitOfWork, clock, random } = world;
  const ownParts = [users, books, transactions, getTransaction, unitOfWork, clock, random] as const;
  const sent = { userId, channel: 'telegram', originChatId: undefined } as const;
  switch (fields.kind) {
    case 'income':
      return (await new RecordIncome(...ownParts).execute({ userId, ...fields })).id;
    case 'transfer':
      return (await new RecordTransfer(...ownParts).execute({ userId, ...fields })).id;
    case 'expense':
      return (await world.recordExpense.execute({ ...sent, ...fields })).id;
    case 'loan':
    case 'settlement':
      return (await world.recordLoanOrSettlement.execute({ ...sent, ...fields })).id;
  }
}

/** Picks one of several values by a fixed sequence, so a run repeats. */
function pickerFrom(seed: number) {
  let state = seed;
  return <T>(values: readonly T[]): T => {
    state = (state * 48_271) % 2_147_483_647;
    const value = values[Math.floor((state / 2_147_483_647) * values.length)];
    return value as T;
  };
}
