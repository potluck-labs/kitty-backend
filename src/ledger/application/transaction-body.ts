import type { Id } from '../../shared/ids.js';
import type { SenderAccount } from '../domain/sender.js';
import type { TransactionView } from './transaction-view.js';

export type TransactionBody = ReturnType<typeof transactionBody>;

/**
 * The contract's `Transaction` for this view, as plain JSON: every time is ISO 8601 text. It is
 * here and not in the HTTP adapter, because a Notification holds the same body as a response.
 */
export function transactionBody(transaction: TransactionView) {
  switch (transaction.kind) {
    case 'expense':
      return {
        kind: transaction.kind,
        ...commonBody(transaction),
        group: refBody(transaction.group),
        recorded_by: refBody(transaction.recordedBy),
        category: refBody(transaction.category),
        payer: refBody(transaction.payer),
        merchant: transaction.merchant,
        split: transaction.split,
        shares: transaction.shares.map(({ member, amount }) => ({
          member: refBody(member),
          amount,
        })),
      };
    case 'income':
      return {
        kind: transaction.kind,
        ...commonBody(transaction),
        recorded_by: null,
        account: accountBody(transaction.account),
      };
    case 'transfer':
      return {
        kind: transaction.kind,
        ...commonBody(transaction),
        recorded_by: null,
        from_account: accountBody(transaction.fromAccount),
        to_account: accountBody(transaction.toAccount),
      };
  }
}

/** The fields that every kind has, but for who recorded it. */
function commonBody(transaction: TransactionView) {
  return {
    id: transaction.id,
    revision: transaction.revision,
    recorded_at: transaction.recordedAt.toISOString(),
    happened_at: transaction.happenedAt.toISOString(),
    happened_on: transaction.happenedOn,
    amount: transaction.amount,
    note: transaction.note,
    my_account: transaction.myAccount && accountBody(transaction.myAccount),
    can_change: transaction.canChange,
    deleted_at: transaction.deletedAt && transaction.deletedAt.toISOString(),
  };
}

/** The contract's `GroupRef`, `MemberRef`, or `Category`. All three are an id and a name. */
function refBody({ id, name }: { id: Id; name: string }) {
  return { id, name };
}

/** The contract's `TransactionAccount`. */
function accountBody({ id, name, isUntracked, isClosed }: SenderAccount) {
  return { id, name, is_untracked: isUntracked, is_closed: isClosed };
}
