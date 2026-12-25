import type { Kysely } from 'kysely';
import type { Database } from '../../src/database/database.js';
import type { Id } from '../../src/shared/ids.js';

/**
 * The Postings of Transactions on the Ledger accounts of a User's Book, the highest amount first,
 * and the same amounts by the kind of their Ledger account.
 */
export function transactionPostingsOf(database: Kysely<Database>, userId: Id) {
  return database
    .selectFrom('postings')
    .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
    .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
    .where('books.user_id', '=', userId)
    .where('postings.transaction_id', 'is not', null)
    .orderBy('postings.amount', 'desc')
    .orderBy('ledger_accounts.kind')
    .select([
      'postings.transaction_id',
      'postings.revision_number',
      'postings.amount',
      'postings.is_correction',
      'ledger_accounts.kind',
      'ledger_accounts.account_id',
      'ledger_accounts.category_id',
    ])
    .execute();
}
