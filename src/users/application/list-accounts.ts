import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { type AccountView, accountView } from './account-view.js';
import { findActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface ListAccountsRequest {
  userId: Id;
  /** Whether Closed Accounts are in the list too. */
  includeClosed: boolean;
}

/** Lists a User's Accounts with their Account balances, the oldest first. */
@Injectable()
export class ListAccounts {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
  ) {}

  async execute({ userId, includeClosed }: ListAccountsRequest): Promise<AccountView[]> {
    const user = await findActingUser(this.users, userId);
    const accounts = user.accounts.filter(({ closedAt }) => includeClosed || closedAt === null);
    const sums = await this.ledger.balancesOf(accounts.map(({ id }) => id));
    return accounts.map((account) => accountView(user, account, sums));
  }
}
