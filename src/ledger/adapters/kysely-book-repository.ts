import { Injectable } from '@nestjs/common';
import { type Kysely, sql } from 'kysely';
import type { Database } from '../../database/database.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { BookRepository } from '../application/book-repository.js';
import type { AccountOpening } from '../domain/account-opening.js';
import type { Book } from '../domain/book.js';

/** Books in `books`, `ledger_accounts`, `account_openings`, and `postings`. */
@Injectable()
export class KyselyBookRepository implements BookRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async addIfMissing(book: Book): Promise<Book> {
    const db = this.database.get();
    // When another transaction is adding the User's Book, this waits for it to commit, then
    // finds the row and adds nothing.
    const added = await db
      .insertInto('books')
      .values({ id: book.id, user_id: book.userId })
      .onConflict((conflict) => conflict.column('user_id').doNothing())
      .returning('id')
      .executeTakeFirst();
    if (added === undefined) return this.bookOf(db, book.userId);
    await db
      .insertInto('ledger_accounts')
      .values([
        { id: book.openingBalanceId, book_id: book.id, kind: 'opening_balance' },
        { id: book.incomeId, book_id: book.id, kind: 'income' },
        { id: book.correctionId, book_id: book.id, kind: 'correction' },
      ])
      .execute();
    return book;
  }

  /** The Book of a User who has one. */
  private async bookOf(db: Kysely<Database>, userId: Id): Promise<Book> {
    const row = await db
      .selectFrom('books')
      .innerJoin('ledger_accounts as opening', (join) =>
        join.onRef('opening.book_id', '=', 'books.id').on('opening.kind', '=', 'opening_balance'),
      )
      .innerJoin('ledger_accounts as income', (join) =>
        join.onRef('income.book_id', '=', 'books.id').on('income.kind', '=', 'income'),
      )
      .innerJoin('ledger_accounts as correction', (join) =>
        join.onRef('correction.book_id', '=', 'books.id').on('correction.kind', '=', 'correction'),
      )
      .select([
        'books.id',
        'opening.id as openingBalanceId',
        'income.id as incomeId',
        'correction.id as correctionId',
      ])
      .where('books.user_id', '=', userId)
      .executeTakeFirstOrThrow();
    return { ...row, userId };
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
    await db
      .insertInto('postings')
      .values(
        opening.postings.map((posting) => ({
          id: posting.id,
          account_opening_id: opening.id,
          ledger_account_id: posting.ledgerAccountId,
          amount: posting.amount,
        })),
      )
      .execute();
  }

  async balancesOf(accountIds: readonly Id[]): Promise<Map<Id, number>> {
    // Postgres has no empty `in ()`.
    if (accountIds.length === 0) return new Map();
    const rows = await this.database
      .get()
      .selectFrom('postings')
      .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
      .where('ledger_accounts.account_id', 'in', accountIds)
      .groupBy('ledger_accounts.account_id')
      .select([
        'ledger_accounts.account_id',
        // Postgres sums a `bigint` column as `numeric`, which `pg` returns as a string. As an
        // `int8` it becomes a number (ADR 0013).
        sql<number>`sum(postings.amount)::int8`.as('balance'),
      ])
      .$narrowType<{ account_id: Id }>()
      .execute();
    return new Map(rows.map((row) => [row.account_id, row.balance]));
  }
}
