import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { type Account, newUser, type User } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryBooks,
  InMemoryTransactions,
  InMemoryUsers,
  passThroughUnitOfWork,
} from './fakes.js';

const OPENED_AT = new Date('2026-11-01T09:00:00.000Z');
/** When a unit test records its Transactions. */
export const NOW = new Date('2026-12-25T09:00:00.000Z');

/**
 * Users who can record Transactions, over fakes, with what a use case that records one needs.
 *
 * Ana's Default Account is Bank. Her Book holds 15000 on it and 2000 on Cash. Her Account Old is
 * Closed, and she deleted Gone. Ben has Savings. Cleo has only Untracked money.
 */
export async function usersWhoRecord({ timeZone = 'Europe/Berlin' } = {}) {
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const transactions = new InMemoryTransactions();
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const ledger = fakeLedger({ clock, random, books, transactions });
  const ana = user('ana', '1001');
  await users.add({
    ...ana,
    timeZone,
    defaultAccountId: 'bank',
    accounts: [
      ...ana.accounts,
      account('bank', 'Bank'),
      account('cash', 'Cash'),
      account('old', 'Old', OPENED_AT),
      account('gone', 'Gone'),
    ],
  });
  users.deleteAccount('gone');
  const ben = user('ben', '1002');
  await users.add({
    ...ben,
    defaultAccountId: 'savings',
    accounts: [...ben.accounts, account('savings', 'Savings')],
  });
  await users.add(user('cleo', '1003'));
  for (const [accountId, openingBalance] of [['bank', 15000] as const, ['cash', 2000] as const]) {
    await ledger.openAccount({ userId: 'ana', accountId, openedOn: '2026-11-01', openingBalance });
  }
  return {
    users: new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []),
    books,
    transactions,
    ledger,
    unitOfWork: passThroughUnitOfWork,
    clock,
    random,
  };
}

/** A User as sign-up creates them, so with only Untracked money. */
function user(id: string, channelUserId: string): User {
  return newUser({
    ids: {
      user: id,
      channelIdentity: `${id}-telegram`,
      untrackedMoney: `${id}-untracked`,
      personalGroup: `${id}-personal`,
    },
    channel: 'telegram',
    channelUserId,
    username: id,
    noticeVersion: 1,
    acceptedAt: OPENED_AT,
  });
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  return { id, name, nameKey: name.toLowerCase(), openedAt: OPENED_AT, closedAt };
}
