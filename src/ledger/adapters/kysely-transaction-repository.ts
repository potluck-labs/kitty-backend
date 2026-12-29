import { Injectable } from '@nestjs/common';
import { CurrentDatabase } from '../../database/transactions.js';
import type { TransactionRepository } from '../application/transaction-repository.js';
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
}
