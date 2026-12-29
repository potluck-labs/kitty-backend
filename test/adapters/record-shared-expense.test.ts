import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { CurrentDatabase } from '../../src/database/transactions.js';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { NotifyParties } from '../../src/ledger/application/notify-parties.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import { type BookOwner, newBook } from '../../src/ledger/domain/book.js';
import { systemClock } from '../../src/shared/clock.js';
import { type Id, newId } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { groupWithDad } from '../support/groups.js';
import { overlapAtPause } from '../support/overlap.js';
import { transactionPostingsOf } from '../support/postings.js';

/** Recording an Expense that several Members share, logged in as `kitty_app`. */
describe('recording a shared Expense against Postgres', () => {
  let backend: Backend;
  let database: Kysely<Database>;

  beforeAll(async () => {
    backend = await startBackend();
    database = backend.get(DATABASE);
  });

  afterAll(async () => {
    await backend.stop();
  });

  async function signUp(firstName: string): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: newActor(),
      username: undefined,
      noticeVersion: 1,
      firstName,
    });
    return userId;
  }

  /** A Group of Ana, Ben, and the Placeholder Member Dad. None of them has a Book yet. */
  async function trip() {
    const [ana, ben] = [await signUp('Ana'), await signUp('Ben')];
    const made = await groupWithDad(
      (token) => backend.get(token),
      [ana, { userId: ben, firstName: 'Ben' }],
    );
    const { groupId, categoryId, dad, memberOf } = made;
    const [anaInTrip, benInTrip] = [memberOf(ana), memberOf(ben)];
    /** An Expense that this User paid, split equally among all three. */
    const paidBy = (userId: Id, amount: number) => ({
      userId,
      amount,
      groupId,
      categoryId,
      payerMemberId: memberOf(userId),
      accountId: undefined,
      split: { kind: 'equal' as const, member_ids: [anaInTrip, benInTrip, dad] },
      merchant: null,
      note: null,
      happenedAt: undefined,
      channel: 'telegram' as const,
      originChatId: undefined,
    });
    return { ana, ben, dad, anaInTrip, benInTrip, categoryId, paidBy };
  }

  /**
   * The Ledger accounts of an Account, a Category, or a balance in someone's Book, each with the
   * sum of its Postings. One that was made twice is in here twice.
   */
  function balancesInBookOf(ownerId: Id) {
    return database
      .selectFrom('ledger_accounts')
      .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
      .innerJoin('postings', 'postings.ledger_account_id', 'ledger_accounts.id')
      .where((where) =>
        where.or([
          where('books.user_id', '=', ownerId),
          where('books.placeholder_member_id', '=', ownerId),
        ]),
      )
      .groupBy('ledger_accounts.id')
      .select([
        'ledger_accounts.kind',
        'ledger_accounts.other_member_id as with',
        sql<number>`sum(postings.amount)::int8`.as('sum'),
      ])
      .orderBy('ledger_accounts.kind')
      .orderBy('sum', 'desc')
      .execute();
  }

  it("stores each person's Postings in their own Book, a Placeholder Member's too", async () => {
    const { ana, ben, dad, anaInTrip, benInTrip, categoryId, paidBy } = await trip();

    const { id } = await backend.get(RecordExpense).execute(paidBy(ana, 3690));

    const onRevision = {
      transaction_id: id,
      revision_number: 1,
      is_correction: false,
      account_id: null,
      category_id: null,
      other_member_id: null,
    };
    const onGroceries = { ...onRevision, kind: 'category', category_id: categoryId, amount: 1230 };
    const shared = { ...onRevision, kind: 'shared' };
    const anas = await transactionPostingsOf(database, ana);
    expect(anas).toHaveLength(4);
    expect(anas).toEqual(
      expect.arrayContaining([
        onGroceries,
        { ...shared, other_member_id: benInTrip, amount: 1230 },
        { ...shared, other_member_id: dad, amount: 1230 },
        { ...onRevision, kind: 'account', account_id: expect.any(String) as string, amount: -3690 },
      ]),
    );
    for (const sharer of [ben, dad]) {
      expect(await transactionPostingsOf(database, sharer)).toEqual([
        onGroceries,
        { ...shared, other_member_id: anaInTrip, amount: -1230 },
      ]);
    }
  });

  it("takes what a Placeholder Member paid from that Member's own Untracked money", async () => {
    const { ana, dad, anaInTrip, benInTrip, paidBy } = await trip();

    await backend.get(RecordExpense).execute({ ...paidBy(ana, 3690), payerMemberId: dad });

    const { id: untrackedMoney } = await database
      .selectFrom('accounts')
      .select('id')
      .where('placeholder_member_id', '=', dad)
      .executeTakeFirstOrThrow();
    const dads = await transactionPostingsOf(database, dad);
    expect(dads).toHaveLength(4);
    expect(dads).toMatchObject([
      { kind: 'category', amount: 1230 },
      { kind: 'shared', amount: 1230 },
      { kind: 'shared', amount: 1230 },
      { kind: 'account', account_id: untrackedMoney, amount: -3690 },
    ]);
    expect(dads.map((posting) => posting.other_member_id)).toEqual(
      expect.arrayContaining([anaInTrip, benInTrip]),
    );
    expect(await balancesInBookOf(ana)).toEqual([
      { kind: 'category', with: null, sum: 1230 },
      { kind: 'shared', with: dad, sum: -1230 },
    ]);
  });

  // Ana's Expense needs 3 Books and 8 Ledger accounts, and stops after each of them in turn. When
  // the Books are missing, the first one makes Ben wait. When they are there, a Ledger account does.
  it.each(
    ['missing', 'there'].flatMap((books) =>
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((step) => ({ books, step })),
    ),
  )(
    'records one by Ana and one by Ben at the same time, with their Books $books and Ana stopping after step $step',
    async ({ books: booksAre, step }) => {
      const { ana, ben, dad, anaInTrip, benInTrip, paidBy } = await trip();
      if (booksAre === 'there') {
        await addBooks([
          { kind: 'user', id: ana },
          { kind: 'user', id: ben },
          { kind: 'placeholder_member', id: dad },
        ]);
      }
      // In the other order than Ana's, so what one Split lists first decides nothing.
      const bensSplit = { kind: 'equal' as const, member_ids: [dad, benInTrip, anaInTrip] };
      let steps = 0;

      const recorded = await overlapAtPause(
        backend,
        (pause) => {
          const books = booksCalling(async () => {
            steps++;
            if (steps === step) await pause();
          });
          return new RecordExpense(
            backend.get(UsersFrontDesk),
            backend.get(GroupsFrontDesk),
            backend.get<CategoryRepository>(CATEGORY_REPOSITORY),
            books,
            backend.get<TransactionRepository>(TRANSACTION_REPOSITORY),
            backend.get(GetTransaction),
            backend.get(NotifyParties),
            backend.get<UnitOfWork>(UNIT_OF_WORK),
            systemClock,
            systemRandom,
          ).execute(paidBy(ana, 900));
        },
        () => backend.get(RecordExpense).execute({ ...paidBy(ben, 600), split: bensSplit }),
      );

      expect(steps).toBe(11);
      expect(recorded).toMatchObject([{ amount: 900 }, { amount: 600 }]);
      expect(await balancesInBookOf(ana)).toEqual([
        { kind: 'account', with: null, sum: -900 },
        { kind: 'category', with: null, sum: 500 },
        { kind: 'shared', with: dad, sum: 300 },
        { kind: 'shared', with: benInTrip, sum: 100 },
      ]);
      expect(await balancesInBookOf(ben)).toEqual([
        { kind: 'account', with: null, sum: -600 },
        { kind: 'category', with: null, sum: 500 },
        { kind: 'shared', with: dad, sum: 200 },
        { kind: 'shared', with: anaInTrip, sum: -100 },
      ]);
      expect(await balancesInBookOf(dad)).toEqual([
        { kind: 'category', with: null, sum: 500 },
        { kind: 'shared', with: benInTrip, sum: -200 },
        { kind: 'shared', with: anaInTrip, sum: -300 },
      ]);
    },
  );

  it('leaves no Notification when it fails after writing one', async () => {
    const { ana, ben, paidBy } = await trip();
    /** The types of Ben's Notifications, as the running unit of work sees them. */
    const toBen = async () => {
      const rows = await backend
        .get(CurrentDatabase)
        .get()
        .selectFrom('notifications')
        .where('recipient_user_id', '=', ben)
        .select('type')
        .execute();
      return rows.map(({ type }) => type);
    };
    const unitOfWork = backend.get<UnitOfWork>(UNIT_OF_WORK);
    let written: string[] = [];
    /** Fails once all the work is done. */
    const failing: UnitOfWork = {
      allOrNothing: (work) =>
        unitOfWork.allOrNothing(async () => {
          await work();
          written = await toBen();
          throw new Error('The unit of work failed.');
        }),
    };
    const recordExpense = new RecordExpense(
      backend.get(UsersFrontDesk),
      backend.get(GroupsFrontDesk),
      backend.get<CategoryRepository>(CATEGORY_REPOSITORY),
      backend.get<BookRepository>(BOOK_REPOSITORY),
      backend.get<TransactionRepository>(TRANSACTION_REPOSITORY),
      backend.get(GetTransaction),
      backend.get(NotifyParties),
      failing,
      systemClock,
      systemRandom,
    );

    await expect(recordExpense.execute(paidBy(ana, 3690))).rejects.toThrow(
      'The unit of work failed.',
    );

    expect(written).toEqual(['transaction_recorded']);
    expect(await toBen()).toEqual([]);
    expect(await transactionPostingsOf(database, ana)).toEqual([]);
  });

  /** Makes a Book for each of them, with none of the Ledger accounts that an Expense needs. */
  function addBooks(owners: readonly BookOwner[]): Promise<void> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      for (const owner of owners) {
        await backend
          .get<BookRepository>(BOOK_REPOSITORY)
          .addIfMissing(newBook(owner, () => newId(systemClock, systemRandom)));
      }
    });
  }

  /** The real Books, which call this after each Book and each Ledger account they add. */
  function booksCalling(afterAdding: () => Promise<void>): BookRepository {
    const books = backend.get<BookRepository>(BOOK_REPOSITORY);
    const then = async <T>(adding: Promise<T>): Promise<T> => {
      const added = await adding;
      await afterAdding();
      return added;
    };
    return {
      addIfMissing: (book) => then(books.addIfMissing(book)),
      addOpening: (opening) => books.addOpening(opening),
      openingOf: (accountId) => books.openingOf(accountId),
      addPostings: (openingId, postings) => books.addPostings(openingId, postings),
      ledgerAccountOf: (accountId) => books.ledgerAccountOf(accountId),
      addUntrackedMoneyLedgerAccountIfMissing: (added) =>
        then(books.addUntrackedMoneyLedgerAccountIfMissing(added)),
      addCategoryTotalLedgerAccountIfMissing: (added) =>
        then(books.addCategoryTotalLedgerAccountIfMissing(added)),
      addBalanceLedgerAccountIfMissing: (added) =>
        then(books.addBalanceLedgerAccountIfMissing(added)),
    };
  }
});
