import { Injectable } from '@nestjs/common';
import { type Kysely, sql } from 'kysely';
import type { Database } from '../../database/database.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { BookRepository } from '../application/book-repository.js';
import type { AccountOpening } from '../domain/account-opening.js';
import type {
  BalanceLedgerAccount,
  Book,
  BookOwner,
  CategoryLedgerAccount,
  UntrackedMoneyLedgerAccount,
} from '../domain/book.js';
import type { Posting } from '../domain/posting.js';

/** The column of `books` that names each kind of owner. */
const OWNER_COLUMNS = {
  user: 'user_id',
  placeholder_member: 'placeholder_member_id',
} as const satisfies Record<BookOwner['kind'], string>;

/** Books in `books`, `ledger_accounts`, `account_openings`, and `postings`. */
@Injectable()
export class KyselyBookRepository implements BookRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async addIfMissing(book: Book): Promise<Book> {
    const db = this.database.get();
    const { owner } = book;
    // When another transaction is adding this person's Book, this waits for it to commit, then
    // finds the row and adds nothing.
    const added = await db
      .insertInto('books')
      .values({
        id: book.id,
        user_id: owner.kind === 'user' ? owner.id : null,
        placeholder_member_id: owner.kind === 'placeholder_member' ? owner.id : null,
      })
      .onConflict((conflict) => conflict.column(OWNER_COLUMNS[owner.kind]).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (added === undefined) return this.bookOf(db, owner);
    await db
      .insertInto('ledger_accounts')
      .values([
        { id: book.openingBalanceLedgerAccountId, book_id: book.id, kind: 'opening_balance' },
        { id: book.incomeLedgerAccountId, book_id: book.id, kind: 'income' },
        { id: book.correctionLedgerAccountId, book_id: book.id, kind: 'correction' },
      ])
      .execute();
    return book;
  }

  /** The Book of someone who has one. */
  private async bookOf(db: Kysely<Database>, owner: BookOwner): Promise<Book> {
    const book = await db
      .selectFrom('books')
      .innerJoin('ledger_accounts as opening_balance', 'opening_balance.book_id', 'books.id')
      .innerJoin('ledger_accounts as income', 'income.book_id', 'books.id')
      .innerJoin('ledger_accounts as correction', 'correction.book_id', 'books.id')
      .where(`books.${OWNER_COLUMNS[owner.kind]}`, '=', owner.id)
      .where('opening_balance.kind', '=', 'opening_balance')
      .where('income.kind', '=', 'income')
      .where('correction.kind', '=', 'correction')
      .select([
        'books.id',
        'opening_balance.id as openingBalanceLedgerAccountId',
        'income.id as incomeLedgerAccountId',
        'correction.id as correctionLedgerAccountId',
      ])
      .executeTakeFirstOrThrow();
    return { ...book, owner };
  }

  async addOpening(opening: AccountOpening): Promise<void> {
    const db = this.database.get();
    await db
      .insertInto('ledger_accounts')
      .values({
        id: opening.ledgerAccountId,
        book_id: opening.bookId,
        kind: 'account',
        account_id: opening.accountId,
      })
      .execute();
    await db
      .insertInto('account_openings')
      .values({
        id: opening.id,
        account_id: opening.accountId,
        opened_on: opening.openedOn,
      })
      .execute();
    await this.addPostings(opening.id, opening.postings);
  }

  async openingOf(accountId: Id): Promise<AccountOpening> {
    const db = this.database.get();
    const opening = await db
      .selectFrom('account_openings')
      .innerJoin('ledger_accounts as own', 'own.account_id', 'account_openings.account_id')
      .innerJoin('ledger_accounts as opposite', 'opposite.book_id', 'own.book_id')
      .where('account_openings.account_id', '=', accountId)
      .where('opposite.kind', '=', 'opening_balance')
      .select([
        'account_openings.id',
        'own.book_id as bookId',
        'account_openings.account_id as accountId',
        'own.id as ledgerAccountId',
        'opposite.id as openingBalanceLedgerAccountId',
        // As text, because `pg` reads a `date` as local midnight, which can be another day in UTC.
        sql<string>`account_openings.opened_on::text`.as('openedOn'),
      ])
      .executeTakeFirstOrThrow();
    const postings = await db
      .selectFrom('postings')
      .where('account_opening_id', '=', opening.id)
      .select(['id', 'ledger_account_id as ledgerAccountId', 'amount'])
      .execute();
    return { ...opening, postings };
  }

  async addPostings(openingId: Id, postings: readonly Posting[]): Promise<void> {
    await this.database
      .get()
      .insertInto('postings')
      .values(
        postings.map((posting) => ({
          id: posting.id,
          account_opening_id: openingId,
          ledger_account_id: posting.ledgerAccountId,
          amount: posting.amount,
        })),
      )
      .execute();
  }

  async ledgerAccountOf(accountId: Id): Promise<Id> {
    const { id } = await this.database
      .get()
      .selectFrom('ledger_accounts')
      .where('account_id', '=', accountId)
      .select('id')
      .executeTakeFirstOrThrow();
    return id;
  }

  async addUntrackedMoneyLedgerAccountIfMissing({
    id,
    bookId,
    accountId,
  }: UntrackedMoneyLedgerAccount): Promise<Id> {
    // When another transaction is adding the same one, this waits for it to commit, then finds
    // the row and adds nothing.
    const added = await this.database
      .get()
      .insertInto('ledger_accounts')
      .values({ id, book_id: bookId, kind: 'account', account_id: accountId })
      .onConflict((conflict) => conflict.column('account_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    return added === undefined ? this.ledgerAccountOf(accountId) : id;
  }

  async addCategoryTotalLedgerAccountIfMissing({
    id,
    bookId,
    categoryId,
  }: CategoryLedgerAccount): Promise<Id> {
    const db = this.database.get();
    // Waits for another transaction that is adding the same one, as above.
    const added = await db
      .insertInto('ledger_accounts')
      .values({ id, book_id: bookId, kind: 'category', category_id: categoryId })
      .onConflict((conflict) => conflict.columns(['book_id', 'category_id']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (added !== undefined) return id;
    const existing = await db
      .selectFrom('ledger_accounts')
      .where('book_id', '=', bookId)
      .where('category_id', '=', categoryId)
      .select('id')
      .executeTakeFirstOrThrow();
    return existing.id;
  }

  async addBalanceLedgerAccountIfMissing({
    id,
    bookId,
    balance,
    otherMemberId,
  }: BalanceLedgerAccount): Promise<Id> {
    const db = this.database.get();
    // Waits for another transaction that is adding the same one, as above.
    const added = await db
      .insertInto('ledger_accounts')
      .values({ id, book_id: bookId, kind: balance, other_member_id: otherMemberId })
      .onConflict((conflict) =>
        conflict.columns(['book_id', 'other_member_id', 'kind']).doNothing(),
      )
      .returning('id')
      .executeTakeFirst();
    if (added !== undefined) return id;
    const existing = await db
      .selectFrom('ledger_accounts')
      .where('book_id', '=', bookId)
      .where('other_member_id', '=', otherMemberId)
      .where('kind', '=', balance)
      .select('id')
      .executeTakeFirstOrThrow();
    return existing.id;
  }
}
