import type { Kysely } from 'kysely';
import type { Database } from '../../src/database/database.js';
import type { Id } from '../../src/shared/ids.js';

/**
 * The Postings of Transactions on the Ledger accounts of someone's Book, the highest amount first,
 * and the same amounts by the kind of their Ledger account.
 *
 * @param ownerId The User, or the Placeholder Member, whose Book it is.
 */
export function transactionPostingsOf(database: Kysely<Database>, ownerId: Id) {
  return database
    .selectFrom('postings')
    .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
    .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
    .where((where) =>
      where.or([
        where('books.user_id', '=', ownerId),
        where('books.placeholder_member_id', '=', ownerId),
      ]),
    )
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
      'ledger_accounts.other_member_id',
    ])
    .execute();
}
