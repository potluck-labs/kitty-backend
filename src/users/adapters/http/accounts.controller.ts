import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { AddAccount } from '../../application/add-account.js';
import { ListAccounts, type ListedAccount } from '../../application/list-accounts.js';

/** The body of `POST /v1/me/accounts`. The request check has held it to `CreateAccountRequest`. */
interface CreateAccountRequest {
  name: string;
  /** In cents. 0 when it is left out. */
  opening_balance?: number;
}

/** `/v1/me/accounts`: lists the acting User's Accounts, and adds one. */
@Controller('v1/me/accounts')
export class AccountsController {
  constructor(
    private readonly addAccount: AddAccount,
    private readonly listAccounts: ListAccounts,
  ) {}

  @Get()
  @NeedsUser()
  async list(@ActingUser() userId: Id, @Query('include_closed') includeClosed?: 'true' | 'false') {
    // The request check has held the parameter to a boolean, which arrives as text.
    const accounts = await this.listAccounts.execute({
      userId,
      includeClosed: includeClosed === 'true',
    });
    return accounts.map(accountBody);
  }

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(@ActingUser() userId: Id, @Body() body: CreateAccountRequest) {
    const account = await this.addAccount.execute({
      userId,
      name: body.name,
      openingBalance: body.opening_balance ?? 0,
    });
    // A new Account is open, and never Untracked money.
    return accountBody({ ...account, isUntracked: false, closedAt: null });
  }
}

/** The contract's `Account`. */
function accountBody(account: ListedAccount) {
  return {
    id: account.id,
    name: account.name,
    balance: account.balance,
    opening_balance: account.openingBalance,
    is_default: account.isDefault,
    is_untracked: account.isUntracked,
    closed_at: account.closedAt,
  };
}
