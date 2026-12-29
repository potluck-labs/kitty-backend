import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { newPersonalGroup } from '../../src/groups/domain/group.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { NotifyParties } from '../../src/ledger/application/notify-parties.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import { RecordLoanOrSettlement } from '../../src/ledger/application/record-loan-or-settlement.js';
import type { Category } from '../../src/ledger/domain/category.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { matchKey } from '../../src/shared/match-key.js';
import type { Random } from '../../src/shared/random.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { type Account, newUser, type User } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryBooks,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryOutbox,
  InMemoryTransactions,
  InMemoryUsers,
  passThroughUnitOfWork,
} from './fakes.js';

/** When every Account opened but Untracked money, which has no opening, and Cash. */
export const OPENED_AT = new Date('2026-11-01T09:00:00.000Z');
/** When Cash opened, before every other Account. */
export const CASH_OPENED_AT = new Date('2026-10-15T09:00:00.000Z');
/** When a unit test records its Transactions. */
export const NOW = new Date('2026-12-25T09:00:00.000Z');

/**
 * Users who can record Transactions, over fakes, with what a use case that records one needs.
 *
 * Ana's Default Account is Bank. Her Book holds 15000 on it and 2000 on Cash. Her Account Old is
 * Closed, and she deleted Gone. Ben's Default Account is Savings, at 0. Cleo and Dan have only
 * Untracked money, which has no opening. Cash opened on 15 October, and every other Account but
 * Untracked money on 1 November.
 *
 * Each has a Personal Group, such as `ana-personal`, with the Member `ana-member` and the Category
 * `ana-eating-out`. Ana and Ben also share the Group `flat`, with the Members `ana-in-flat` and
 * `ben-in-flat` and the Category `flat-rent`. Ana, Ben, and Dan share the Group `trip`, with the
 * Members `ana-in-trip`, `ben-in-trip`, and `dan-in-trip` and the Category `trip-groceries`. Ana
 * shares the Group `home` with the Placeholder Member `dad-in-home`. She is `ana-in-home` there, and
 * it has the Category `home-rent`.
 *
 * No Group has a chat.
 */
export async function usersWhoRecord({
  timeZone = 'Europe/Berlin',
  random = countingRandom(),
}: { timeZone?: string | undefined; random?: Random | undefined } = {}) {
  const users = new InMemoryUsers();
  const books = new InMemoryBooks();
  const transactions = new InMemoryTransactions(books);
  const groups = new InMemoryGroups();
  const categories = new InMemoryCategories();
  const clock = fixedClock(NOW);
  const ledger = fakeLedger({ clock, random, categories, books, transactions });
  const ana = user('ana', '1001');
  await users.add({
    ...ana,
    timeZone,
    defaultAccountId: 'bank',
    accounts: [
      ...ana.accounts,
      account('bank', 'Bank'),
      { ...account('cash', 'Cash'), openedAt: CASH_OPENED_AT },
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
  await users.add(user('dan', '1004'));
  for (const [userId, accountId, openedOn, openingBalance] of [
    ['ana', 'bank', '2026-11-01', 15000],
    ['ana', 'cash', '2026-10-15', 2000],
    ['ben', 'savings', '2026-11-01', 0],
  ] as const) {
    await ledger.openAccount({ userId, accountId, openedOn, openingBalance });
  }
  for (const [userId, firstName] of [
    ['ana', 'Ana'],
    ['ben', 'Ben'],
    ['cleo', 'Cleo'],
    ['dan', 'Dan'],
  ] as const) {
    const ids = { group: `${userId}-personal`, member: `${userId}-member` };
    await groups.add(newPersonalGroup({ ids, userId, firstName }));
    await categories.add([category(`${userId}-eating-out`, 'Eating out', ids.group)]);
  }
  await groups.add({
    id: 'flat',
    name: 'Flat',
    ownerUserId: 'ben',
    personalUserId: null,
    inviteCode: 'flat-code',
    chatLinks: [],
    members: [
      { id: 'ana-in-flat', userId: 'ana', name: 'Ana', nameKey: 'ana' },
      { id: 'ben-in-flat', userId: 'ben', name: 'Ben', nameKey: 'ben' },
    ],
  });
  await categories.add([category('flat-rent', 'Rent', 'flat')]);
  await groups.add({
    id: 'trip',
    name: 'Trip',
    ownerUserId: 'ana',
    personalUserId: null,
    inviteCode: 'trip-code',
    chatLinks: [],
    members: [
      { id: 'ana-in-trip', userId: 'ana', name: 'Ana', nameKey: 'ana' },
      { id: 'ben-in-trip', userId: 'ben', name: 'Ben', nameKey: 'ben' },
      { id: 'dan-in-trip', userId: 'dan', name: 'Dan', nameKey: 'dan' },
    ],
  });
  await categories.add([category('trip-groceries', 'Groceries', 'trip')]);
  await groups.add({
    id: 'home',
    name: 'Home',
    ownerUserId: 'ana',
    personalUserId: null,
    inviteCode: 'home-code',
    chatLinks: [],
    members: [
      { id: 'ana-in-home', userId: 'ana', name: 'Ana', nameKey: 'ana' },
      {
        id: 'dad-in-home',
        userId: null,
        untrackedMoneyId: 'dad-untracked',
        name: 'Dad',
        nameKey: 'dad',
      },
    ],
  });
  await categories.add([category('home-rent', 'Rent', 'home')]);
  const usersDesk = new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []);
  const groupsDesk = new GroupsFrontDesk(groups, clock, random);
  const outbox = new InMemoryOutbox();
  const getTransaction = new GetTransaction(usersDesk, groupsDesk, categories, transactions);
  const notifyParties = new NotifyParties(
    usersDesk,
    new NotificationsFrontDesk(outbox, clock, random),
    getTransaction,
  );
  return {
    users: usersDesk,
    groups: groupsDesk,
    /** For a test that adds a User or a Group of its own. */
    repositories: { users, groups },
    categories,
    books,
    transactions,
    getTransaction,
    notifyParties,
    outbox,
    recordExpense: new RecordExpense(
      usersDesk,
      groupsDesk,
      categories,
      books,
      transactions,
      getTransaction,
      notifyParties,
      passThroughUnitOfWork,
      clock,
      random,
    ),
    recordLoanOrSettlement: new RecordLoanOrSettlement(
      usersDesk,
      groupsDesk,
      books,
      transactions,
      getTransaction,
      notifyParties,
      passThroughUnitOfWork,
      clock,
      random,
    ),
    ledger,
    unitOfWork: passThroughUnitOfWork,
    clock,
    random,
  };
}

/** A User as sign-up creates them, so with only Untracked money. */
export function user(id: string, channelUserId: string): User {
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
    acceptedAt: CASH_OPENED_AT,
  });
}

function account(id: string, name: string, closedAt: Date | null = null): Account {
  return { id, name, nameKey: name.toLowerCase(), openedAt: OPENED_AT, closedAt };
}

function category(id: string, name: string, groupId: string): Category {
  return { id, groupId, name, nameKey: matchKey(name), sortOrder: 0 };
}
