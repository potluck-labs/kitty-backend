import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { TransactionRepository } from '../application/transaction-repository.js';
import { isBalanceKind } from '../domain/book.js';
import type { RecordedTransaction } from '../domain/recorded-transaction.js';
import type { Split } from '../domain/split.js';
import type { Transaction } from '../domain/transaction.js';

/** Transactions in `transactions`, `transaction_revisions`, and `postings`. */
@Injectable()
export class KyselyTransactionRepository implements TransactionRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async add({ revision, ...transaction }: Transaction): Promise<void> {
    const db = this.database.get();
    await db
      .insertInto('transactions')
      .values({
        id: transaction.id,
        kind: transaction.kind,
        group_id: transaction.groupId,
        recorded_by_member_id: transaction.recordedByMemberId,
        recorded_at: transaction.recordedAt,
      })
      .execute();
    await db
      .insertInto('transaction_revisions')
      .values({
        transaction_id: transaction.id,
        number: revision.number,
        author_member_id: revision.authorMemberId,
        recorded_at: revision.recordedAt,
        // As text, because `pg` would write a `Date` with the machine's offset cut to whole minutes,
        // and long ago the offsets of time zones had seconds too.
        happened_at: revision.happenedAt.toISOString(),
        // As text, because `pg` would write a `Date` as its day in the machine's time zone.
        happened_on: revision.happenedOn,
        category_id: revision.categoryId,
        merchant: revision.merchant,
        note: revision.note,
        // As text, because the column's type has no read-only arrays.
        split: revision.split && JSON.stringify(revision.split),
      })
      .execute();
    await db
      .insertInto('postings')
      .values(
        revision.postings.map((posting) => ({
          id: posting.id,
          transaction_id: transaction.id,
          revision_number: revision.number,
          ledger_account_id: posting.ledgerAccountId,
          amount: posting.amount,
          is_correction: posting.isCorrection,
        })),
      )
      .execute();
  }

  async findById(id: Id): Promise<RecordedTransaction | undefined> {
    const db = this.database.get();
    const current = await db
      .selectFrom('transactions')
      .innerJoin('transaction_revisions', 'transaction_revisions.transaction_id', 'transactions.id')
      .where('transactions.id', '=', id)
      .orderBy('transaction_revisions.number', 'desc')
      .limit(1)
      .select([
        'transactions.kind',
        'transactions.group_id as groupId',
        'transactions.recorded_by_member_id as recordedByMemberId',
        'transactions.recorded_at as recordedAt',
        'transaction_revisions.number',
        'transaction_revisions.author_member_id as authorMemberId',
        'transaction_revisions.recorded_at as revisedAt',
        'transaction_revisions.happened_at as happenedAt',
        // As text, because `pg` reads a `date` as local midnight, which can be another day in UTC.
        sql<string>`transaction_revisions.happened_on::text`.as('happenedOn'),
        'transaction_revisions.category_id as categoryId',
        'transaction_revisions.merchant',
        'transaction_revisions.note',
        // `add` wrote it from a `Split`.
        sql<Split | null>`transaction_revisions.split`.as('split'),
      ])
      .$narrowType<{ kind: Transaction['kind'] }>()
      .executeTakeFirst();
    if (current === undefined) return undefined;
    // Those of the older revisions too, because they say who else was a Party.
    const postings = await db
      .selectFrom('postings')
      .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
      .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
      .where('postings.transaction_id', '=', id)
      .select([
        'postings.revision_number as revisionNumber',
        sql<Id>`coalesce(books.user_id, books.placeholder_member_id)`.as('ownerId'),
        'ledger_accounts.account_id as accountId',
        'ledger_accounts.category_id as categoryId',
        'ledger_accounts.kind as ledgerAccountKind',
        'postings.amount',
        'postings.is_correction as isCorrection',
      ])
      .execute();
    const { kind, groupId, recordedByMemberId, recordedAt, revisedAt, ...revision } = current;
    return {
      id,
      kind,
      groupId,
      recordedByMemberId,
      recordedAt,
      revision: {
        ...revision,
        recordedAt: revisedAt,
        postings: postings
          .filter(({ revisionNumber }) => revisionNumber === revision.number)
          .map(({ ownerId, accountId, categoryId, ledgerAccountKind, amount, isCorrection }) => ({
            ownerId,
            accountId,
            categoryId,
            balance: isBalanceKind(ledgerAccountKind) ? ledgerAccountKind : null,
            amount,
            isCorrection,
          })),
      },
      partyIds: new Set(postings.map(({ ownerId }) => ownerId)),
    };
  }
}
