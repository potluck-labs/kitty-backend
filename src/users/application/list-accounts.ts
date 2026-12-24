import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { findActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface ListAccountsRequest {
  userId: Id;
  /** Whether Closed Accounts are in the list too. */
  includeClosed: boolean;
}

/** One of the User's Accounts with its Account balance. */
export interface ListedAccount {
  id: Id;
  name: string;
  /** The sum of the Account's Postings, in cents. */
  balance: number;
  /** In cents. `null` for Untracked money, which has none. */
  openingBalance: number | null;
  isDefault: boolean;
  isUntracked: boolean;
  /** `null` while the Account is open. */
  closedAt: Date | null;
}

/** Lists a User's Accounts with their Account balances, the oldest first. */
@Injectable()
export class ListAccounts {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
  ) {}

  async execute({ userId, includeClosed }: ListAccountsRequest): Promise<ListedAccount[]> {
    const user = await findActingUser(this.users, userId);
    const accounts = user.accounts.filter(({ closedAt }) => includeClosed || closedAt === null);
    const sums = await this.ledger.balancesOf(accounts.map(({ id }) => id));
    // Untracked money has no Postings until something is recorded on it. Every other Account has
    // had its opening ones since it was added (local ADR 0007).
    const untrackedAtZero = { balance: 0, openingBalance: null };
    return accounts.map((account) => {
      const isUntracked = account.id === user.untrackedMoneyId;
      const accountSums = sums.get(account.id) ?? (isUntracked ? untrackedAtZero : undefined);
      if (accountSums === undefined) {
        throw new Error('An Account other than Untracked money has no Postings.');
      }
      return {
        id: account.id,
        name: account.name,
        balance: accountSums.balance,
        openingBalance: accountSums.openingBalance,
        isDefault: account.id === user.defaultAccountId,
        isUntracked,
        closedAt: account.closedAt,
      };
    });
  }
}
