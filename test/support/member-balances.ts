import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import type { Member } from '../../src/groups/domain/group.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import { placePostings } from '../../src/ledger/application/place-postings.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import { type BalanceKind, bookOwnerOf } from '../../src/ledger/domain/book.js';
import { balancePostings, type PlannedPosting } from '../../src/ledger/domain/planned-posting.js';
import { newTransaction } from '../../src/ledger/domain/transaction.js';
import { systemClock } from '../../src/shared/clock.js';
import { type Id, newId } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { Backend } from './backend.js';

/**
 * Stores that one Member handed money to another, who owes it back from then on. It writes the
 * Postings of a Loan or a Settlement, which no operation records yet. Either Member can be a
 * Placeholder Member. The stored kind is `expense`, because the ledger has no other one for a Group
 * yet, and no balance reads it.
 *
 * @param get The provider the backend uses for a class or token.
 * @param owed The two Members by their ids, and the balance that the amount counts toward.
 */
export async function recordMemberBalance(
  get: Backend['get'],
  {
    groupId,
    balance,
    owedTo: owedToId,
    owedBy: owedById,
    amount,
  }: { groupId: Id; balance: BalanceKind; owedTo: Id; owedBy: Id; amount: number },
): Promise<void> {
  const nextId = () => newId(systemClock, systemRandom);
  const group = await get<GroupRepository>(GROUP_REPOSITORY).findById(groupId);
  const memberOf = (id: Id): Member => {
    const member = group?.members.find((candidate) => candidate.id === id);
    if (member === undefined) throw new Error(`The Group has no Member ${id}.`);
    return member;
  };
  const onUntrackedMoney = async (member: Member, change: number): Promise<PlannedPosting> => {
    const id =
      member.userId === null
        ? member.untrackedMoneyId
        : (await get<UserRepository>(USER_REPOSITORY).findById(member.userId))?.untrackedMoneyId;
    if (id === undefined) throw new Error(`Member ${member.id} has no User.`);
    return {
      owner: bookOwnerOf(member),
      on: { kind: 'account', account: { id, isUntracked: true, openedAt: null } },
      amount: change,
    };
  };

  const [owedTo, owedBy] = [memberOf(owedToId), memberOf(owedById)];
  const planned = [
    await onUntrackedMoney(owedTo, -amount),
    await onUntrackedMoney(owedBy, amount),
    ...balancePostings(balance, { owedTo, owedBy, amount }),
  ];
  await get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
    const postings = await placePostings(get<BookRepository>(BOOK_REPOSITORY), planned, nextId);
    await get<TransactionRepository>(TRANSACTION_REPOSITORY).add(
      newTransaction(
        {
          kind: 'expense',
          groupId,
          recordedByMemberId: owedToId,
          categoryId: null,
          merchant: null,
          split: null,
        },
        { amount, note: null, happenedAt: undefined },
        { postings, timeZone: 'Europe/Berlin', now: new Date() },
        nextId,
      ),
    );
  });
}
