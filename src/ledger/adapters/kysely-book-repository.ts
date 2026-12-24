import { Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { Database } from '../../database/database.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { BookRepository } from '../application/book-repository.js';
import type { AccountOpening } from '../domain/account-opening.js';
import type { Book, NewBook } from '../domain/book.js';

/** Books in `books`, `ledger_accounts`, `account_openings`, and `postings`. */
@Injectable()
export class KyselyBookRepository implements BookRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async addIfMissing(book: NewBook): Promise<Book> {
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
        { id: book.openingBalanceLedgerAccountId, book_id: book.id, kind: 'opening_balance' },
        { id: book.incomeLedgerAccountId, book_id: book.id, kind: 'income' },
        { id: book.correctionLedgerAccountId, book_id: book.id, kind: 'correction' },
      ])
      .execute();
    return book;
  }

  /** The Book of a User who has one. */
  private bookOf(db: Kysely<Database>, userId: Id): Promise<Book> {
    return db
      .selectFrom('books')
      .innerJoin('ledger_accounts', 'ledger_accounts.book_id', 'books.id')
      .where('books.user_id', '=', userId)
      .where('ledger_accounts.kind', '=', 'opening_balance')
      .select([
        'books.id',
        'books.user_id as userId',
        'ledger_accounts.id as openingBalanceLedgerAccountId',
      ])
      .executeTakeFirstOrThrow();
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
}
