import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { TransactionRepository } from '../application/transaction-repository.js';
import { isBalanceKind } from '../domain/book.js';
import type { RecordedTransaction } from '../domain/recorded-transaction.js';
import type { Split } from '../domain/split.js';
import type { Revision, Transaction } from '../domain/transaction.js';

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
    await this.addRevision(transaction.id, revision);
  }

  async addRevision(transactionId: Id, revision: Revision): Promise<void> {
    const db = this.database.get();
    await db
      .insertInto('transaction_revisions')
      .values({
        transaction_id: transactionId,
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
          transaction_id: transactionId,
          revision_number: revision.number,
          ledger_account_id: posting.ledgerAccountId,
          amount: posting.amount,
          is_correction: posting.isCorrection,
          is_cancelling: posting.isCancelling,
        })),
      )
      .execute();
  }

  async addDeletion(transactionId: Id, deletion: Revision): Promise<void> {
    await this.addRevision(transactionId, deletion);
    await this.database
      .get()
      .updateTable('transactions')
      .set({ deleted_at: deletion.recordedAt })
      .where('id', '=', transactionId)
      .execute();
  }

  async lockById(id: Id): Promise<RecordedTransaction | undefined> {
    // This waits for another transaction that holds the row. The queries in `findById` start after
    // that, so they see what it committed. As on a User, the lock doesn't hold up a new row whose
    // foreign key names this one.
    const locked = await this.database
      .get()
      .selectFrom('transactions')
      .where('id', '=', id)
      .select('id')
      .forNoKeyUpdate()
      .executeTakeFirst();
    return locked === undefined ? undefined : this.findById(id);
  }

  async findById(id: Id): Promise<RecordedTransaction | undefined> {
    const db = this.database.get();
    const current = await db
      .selectFrom('transactions')
      .innerJoin('transaction_revisions', 'transaction_revisions.transaction_id', 'transactions.id')
      .where('transactions.id', '=', id)
      // The last revision of a deleted Transaction is the delete's own, so the one before it is
      // what the Transaction said (local ADR 0015).
      .where((where) =>
        where.or([
          where('transactions.deleted_at', 'is', null),
          where(
            'transaction_revisions.number',
            '<',
            where
              .selectFrom('transaction_revisions as others')
              .whereRef('others.transaction_id', '=', 'transactions.id')
              .select(({ fn }) => fn.max('others.number').as('last')),
          ),
        ]),
      )
      .orderBy('transaction_revisions.number', 'desc')
      .limit(1)
      .select([
        'transactions.kind',
        'transactions.group_id as groupId',
        'transactions.recorded_by_member_id as recordedByMemberId',
        'transactions.recorded_at as recordedAt',
        'transactions.deleted_at as deletedAt',
        'transaction_revisions.number',
        'transaction_revisions.author_member_id as authorMemberId',
        'transaction_revisions.recorded_at as revisedAt',
        'transaction_revisions.happened_at as happenedAt',
        // As text, because `pg` reads a `date` as local midnight, which can be another day in UTC.
        sql<string>`transaction_revisions.happened_on::text`.as('happenedOn'),
        'transaction_revisions.category_id as categoryId',
        'transaction_revisions.merchant',
        'transaction_revisions.note',
        // `addRevision` wrote it from a `Split`.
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
        'postings.ledger_account_id as ledgerAccountId',
        sql<Id>`coalesce(books.user_id, books.placeholder_member_id)`.as('ownerId'),
        'ledger_accounts.account_id as accountId',
        'ledger_accounts.category_id as categoryId',
        'ledger_accounts.kind as ledgerAccountKind',
        'postings.amount',
        'postings.is_correction as isCorrection',
        'postings.is_cancelling as isCancelling',
      ])
      .execute();
    const { kind, groupId, recordedByMemberId, recordedAt, deletedAt, revisedAt, ...revision } =
      current;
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
          .filter(
            ({ revisionNumber, isCancelling }) =>
              revisionNumber === revision.number && !isCancelling,
          )
          .map(
            ({
              ledgerAccountId,
              ownerId,
              accountId,
              categoryId,
              ledgerAccountKind,
              amount,
              isCorrection,
            }) => ({
              ledgerAccountId,
              ownerId,
              accountId,
              categoryId,
              balance: isBalanceKind(ledgerAccountKind) ? ledgerAccountKind : null,
              amount,
              isCorrection,
            }),
          ),
      },
      partyIds: new Set(postings.map(({ ownerId }) => ownerId)),
      deletedAt,
    };
  }
}
