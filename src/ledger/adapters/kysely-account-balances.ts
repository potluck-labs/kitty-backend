import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { AccountBalances, AccountSums } from '../application/account-balances.js';

/**
 * Account balances, summed in Postgres from `postings` and never stored (ADR 0004), and whether an
 * Account has Transactions, read from the same rows.
 */
@Injectable()
export class KyselyAccountBalances implements AccountBalances {
  constructor(private readonly database: CurrentDatabase) {}

  async balancesOf(accountIds: readonly Id[]): Promise<Map<Id, AccountSums>> {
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
        // A sum over no rows is null, so an Account with no opening gets null and not 0.
        sql<number | null>`
          (sum(postings.amount) filter (where postings.account_opening_id is not null))::int8
        `.as('opening_balance'),
      ])
      .$narrowType<{ account_id: Id }>()
      .execute();
    return new Map(
      rows.map((row) => [
        row.account_id,
        { balance: row.balance, openingBalance: row.opening_balance },
      ]),
    );
  }

  async hasTransactions(accountId: Id): Promise<boolean> {
    const posting = await this.database
      .get()
      .selectFrom('postings')
      .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
      .where('ledger_accounts.account_id', '=', accountId)
      // A Posting belongs to a Transaction or to an Account opening, never to both.
      .where('postings.transaction_id', 'is not', null)
      .select('postings.id')
      .limit(1)
      .executeTakeFirst();
    return posting !== undefined;
  }
}
