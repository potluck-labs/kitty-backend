import { DeleteTransaction } from '../../src/ledger/application/delete-transaction.js';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import type { Random } from '../../src/shared/random.js';
import type { User } from '../../src/users/domain/user.js';
import { fixedClock } from './fakes.js';
import { NOW, usersWhoRecord } from './users-who-record.js';

/** When a unit test sends its edits and deletes, a day after the Transactions were recorded. */
export const LATER = new Date('2026-12-26T09:00:00.000Z');
/** Before every Account opened. */
export const BEFORE_OPENING = new Date('2026-10-01T09:00:00.000Z');
/** After every Account opened. */
export const AFTER_OPENING = new Date('2026-11-20T14:00:00.000Z');

/** The Users of `usersWhoRecord`, with what a test needs to change what they recorded. */
export async function usersWhoEdit({ random }: { random?: Random | undefined } = {}) {
  const world = await usersWhoRecord({ random });
  /** Changes these fields of a User. */
  const change = async (userId: string, changed: (user: User) => Partial<User>) => {
    const user = await world.repositories.users.findById(userId);
    if (user === undefined) throw new Error('There is no such User.');
    await world.repositories.users.save({ ...user, ...changed(user) });
  };
  return {
    ...world,
    editTransaction: new EditTransaction(
      world.users,
      world.groups,
      world.categories,
      world.books,
      world.transactions,
      world.getTransaction,
      world.notifyParties,
      world.unitOfWork,
      fixedClock(LATER),
      world.random,
    ),
    deleteTransaction: new DeleteTransaction(
      world.users,
      world.groups,
      world.transactions,
      world.notifyParties,
      world.unitOfWork,
      fixedClock(LATER),
      world.random,
    ),
    change,
    /** Opens this Account now for a User, whose Default Account it becomes. */
    openAccount: async (userId: string, accountId: string, openingBalance: number) => {
      const account = { id: accountId, name: accountId, nameKey: accountId, closedAt: null };
      await change(userId, ({ accounts }) => ({
        defaultAccountId: accountId,
        accounts: [...accounts, { ...account, openedAt: LATER }],
      }));
      const openedOn = '2026-12-26';
      await world.ledger.openAccount({ userId, accountId, openedOn, openingBalance });
    },
    /** Closes this Account, whatever its balance is. */
    close: (userId: string, accountId: string) =>
      change(userId, ({ accounts }) => ({
        accounts: accounts.map((account) =>
          account.id === accountId ? { ...account, closedAt: NOW } : account,
        ),
      })),
    /** The Transaction at its current revision, with the Postings in force. */
    current: async (transactionId: string) => {
      const transaction = await world.transactions.findById(transactionId);
      if (transaction === undefined) throw new Error('There is no such Transaction.');
      return transaction;
    },
    balanceOf: async (accountId: string) =>
      (await world.ledger.balancesOf([accountId])).get(accountId)?.balance,
  };
}
