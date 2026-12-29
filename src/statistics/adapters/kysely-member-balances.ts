import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type {
  BalanceKind,
  BookHolder,
  MemberBalance,
  MemberBalances,
  OwnBalance,
} from '../application/member-balances.js';

/**
 * Who owes whom, summed in Postgres from the ledger's `postings` and never stored (ADR 0004).
 * Statistics may read the ledger's tables, and only read them (ADR 0007). The names and the Groups
 * belong to the groups module, so nothing here joins its tables.
 *
 * The ledger's `BalanceKind` says what a sum on a `shared` or `loan` Ledger account means. The sum
 * counts every Posting, so an edit or a delete cancels out.
 */
@Injectable()
export class KyselyMemberBalances implements MemberBalances {
  constructor(private readonly database: CurrentDatabase) {}

  async among(members: readonly BookHolder[]): Promise<MemberBalance[]> {
    // A Book belongs to a User or, for a Placeholder Member, to the Member itself.
    const memberIdByOwnerId = new Map(members.map(({ id, userId }) => [userId ?? id, id]));
    const ownerIds = anyOf([...memberIdByOwnerId.keys()]);
    const rows = await this.balancesWith(members.map(({ id }) => id))
      .where((where) =>
        where.or([
          where('books.user_id', '=', ownerIds),
          where('books.placeholder_member_id', '=', ownerIds),
        ]),
      )
      // The debtor's Book has the same balance below zero, so this reads only the creditor's.
      .having(SUM, '>', 0)
      .select(sql<Id>`coalesce(books.user_id, books.placeholder_member_id)`.as('owner_id'))
      .execute();
    return rows.map(({ kind, otherMemberId, amount, owner_id }) => ({
      kind,
      debtorId: otherMemberId,
      creditorId: found(memberIdByOwnerId.get(owner_id)),
      amount,
    }));
  }

  ofUser(userId: Id, otherMemberIds: readonly Id[]): Promise<OwnBalance[]> {
    return this.balancesWith(otherMemberIds)
      .where('books.user_id', '=', userId)
      .having(SUM, '<>', 0)
      .execute();
  }

  /**
   * The balances with these Members, in every Book. A User has one Book for all their Groups, but
   * a Member belongs to one Group, so the Members also say which Groups.
   */
  private balancesWith(otherMemberIds: readonly Id[]) {
    return (
      this.database
        .get()
        .selectFrom('books')
        .innerJoin('ledger_accounts', 'ledger_accounts.book_id', 'books.id')
        .innerJoin('postings', 'postings.ledger_account_id', 'ledger_accounts.id')
        .where('ledger_accounts.other_member_id', '=', anyOf(otherMemberIds))
        .groupBy(['books.id', 'ledger_accounts.id'])
        .select(['ledger_accounts.kind', 'ledger_accounts.other_member_id as otherMemberId'])
        .select(SUM.as('amount'))
        // Only these two kinds name another Member.
        .$narrowType<{ kind: BalanceKind; otherMemberId: Id }>()
    );
  }
}

/** As an `int8`, so `pg` returns a number and not a string (ADR 0013). */
const SUM = sql<number>`sum(postings.amount)::int8`;

/** Matches any of these ids. Unlike `in ()`, it may have none. */
function anyOf(ids: readonly Id[]) {
  return sql<Id>`any(${ids}::uuid[])`;
}

/** What a map holds for an id that the query was limited to. */
function found(id: Id | undefined): Id {
  if (id === undefined) throw new Error('A Book belongs to nobody who was asked for.');
  return id;
}
