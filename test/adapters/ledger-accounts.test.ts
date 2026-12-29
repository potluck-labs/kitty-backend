import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { newBook } from '../../src/ledger/domain/book.js';
import { systemClock } from '../../src/shared/clock.js';
import { type Id, newId as newIdFrom } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { User } from '../../src/users/domain/user.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlap } from '../support/overlap.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');

const newId = (): Id => newIdFrom(systemClock, systemRandom);

/** The Ledger accounts a Book gets as money moves on them, logged in as `kitty_app`. */
describe('Ledger accounts against Postgres', () => {
  let backend: Backend;
  let books: BookRepository;
  let nextChannelUserId = 8401;
  let ana: User;
  let anasBook: Id;

  beforeAll(async () => {
    backend = await startBackend();
    books = backend.get(BOOK_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Ana has just signed up, so her only Account is Untracked money. */
  beforeEach(async () => {
    ({ user: ana, bookId: anasBook } = await signUp());
  });

  /** A new User with a Book that has only the Ledger accounts every Book has. */
  async function signUp(): Promise<{ user: User; bookId: Id }> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const user = await backend.get<UserRepository>(USER_REPOSITORY).findById(userId);
    if (user === undefined) throw new Error('The User was not signed up.');
    const { id: bookId } = await allOrNothing(() =>
      books.addIfMissing(newBook({ kind: 'user', id: userId }, newId)),
    );
    return { user, bookId };
  }

  function allOrNothing<T>(work: () => Promise<T>): Promise<T> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(work);
  }

  /**
   * Runs both at the same time, each in its own unit of work: `first` has added its row but not
   * committed when `second` runs. Neither locks a User.
   */
  function atTheSameTime(first: () => Promise<Id>, second: () => Promise<Id>): Promise<[Id, Id]> {
    return overlap(
      backend,
      (pausing) =>
        allOrNothing(async () => {
          const id = await first();
          await pausing.save(ana);
          return id;
        }),
      () => allOrNothing(second),
    );
  }

  it('of an Account is not found when the Account has none, also for Untracked money', async () => {
    const users = backend.get<UserRepository>(USER_REPOSITORY);
    const bank = { id: newId(), name: 'Bank', nameKey: 'bank', openedAt: NOW, closedAt: null };
    // Through the repository, because every use case that adds an Account writes its opening too.
    await allOrNothing(() => users.save({ ...ana, accounts: [...ana.accounts, bank] }));

    await expect(books.ledgerAccountOf(bank.id)).rejects.toThrow('no result');
    await expect(books.ledgerAccountOf(ana.untrackedMoneyId)).rejects.toThrow('no result');
  });

  describe('of Untracked money', () => {
    const untrackedMoney = () => ({
      id: newId(),
      bookId: anasBook,
      accountId: ana.untrackedMoneyId,
    });

    it('is added the first time, and is the same one from then on', async () => {
      const added = untrackedMoney();

      expect(await books.addUntrackedMoneyLedgerAccountIfMissing(added)).toBe(added.id);
      expect(await books.addUntrackedMoneyLedgerAccountIfMissing(untrackedMoney())).toBe(added.id);
      expect(await books.ledgerAccountOf(ana.untrackedMoneyId)).toBe(added.id);
    });

    it('is one for two requests that add it at the same time', async () => {
      const added = untrackedMoney();

      const ids = await atTheSameTime(
        () => books.addUntrackedMoneyLedgerAccountIfMissing(added),
        () => books.addUntrackedMoneyLedgerAccountIfMissing(untrackedMoney()),
      );

      expect(ids).toEqual([added.id, added.id]);
    });
  });

  describe('of a Category', () => {
    let groceries: Id;
    let eatingOut: Id;

    beforeEach(async () => {
      const categories = await backend
        .get<CategoryRepository>(CATEGORY_REPOSITORY)
        .listForGroup(ana.personalGroupId);
      const idOf = (name: string): Id => {
        const category = categories.find((candidate) => candidate.name === name);
        if (category === undefined) throw new Error(`The Personal Group has no ${name}.`);
        return category.id;
      };
      groceries = idOf('Groceries');
      eatingOut = idOf('Eating out');
    });

    const categoryTotal = (categoryId: Id, bookId = anasBook) => ({
      id: newId(),
      bookId,
      categoryId,
    });

    it('is added the first time, and is the same one from then on', async () => {
      const added = categoryTotal(groceries);

      expect(await books.addCategoryTotalLedgerAccountIfMissing(added)).toBe(added.id);
      expect(await books.addCategoryTotalLedgerAccountIfMissing(categoryTotal(groceries))).toBe(
        added.id,
      );
    });

    it('is another one for another Category, and for the same Category in another Book', async () => {
      const ben = await signUp();
      const all = [
        categoryTotal(groceries),
        categoryTotal(eatingOut),
        categoryTotal(groceries, ben.bookId),
      ];

      for (const added of all) {
        expect(await books.addCategoryTotalLedgerAccountIfMissing(added)).toBe(added.id);
      }
    });

    it('is one for two requests that add it at the same time', async () => {
      const added = categoryTotal(groceries);

      const ids = await atTheSameTime(
        () => books.addCategoryTotalLedgerAccountIfMissing(added),
        () => books.addCategoryTotalLedgerAccountIfMissing(categoryTotal(groceries)),
      );

      expect(ids).toEqual([added.id, added.id]);
    });
  });
});
