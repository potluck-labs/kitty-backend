import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { AddAccount } from '../../application/add-account.js';
import { CloseAccount } from '../../application/close-account.js';
import { DeleteAccount } from '../../application/delete-account.js';
import { ListAccounts } from '../../application/list-accounts.js';
import { ReopenAccount } from '../../application/reopen-account.js';
import { UpdateAccount } from '../../application/update-account.js';
import { accountBody } from './account-body.js';

/** The body of `POST /v1/me/accounts`. The request check has held it to `CreateAccountRequest`. */
interface CreateAccountRequest {
  name: string;
  /** In cents. 0 when it is left out. */
  opening_balance?: number;
}

/**
 * The body of `PATCH /v1/me/accounts/{account_id}`. The request check has held it to
 * `UpdateAccountRequest`, so at least one field is there.
 */
interface UpdateAccountRequest {
  name?: string;
  /** In cents. */
  opening_balance?: number;
}

/**
 * `/v1/me/accounts`: lists the acting User's Accounts, and adds, changes, deletes, closes, or
 * reopens one.
 */
@Controller('v1/me/accounts')
export class AccountsController {
  constructor(
    private readonly addAccount: AddAccount,
    private readonly closeAccount: CloseAccount,
    private readonly deleteAccount: DeleteAccount,
    private readonly listAccounts: ListAccounts,
    private readonly reopenAccount: ReopenAccount,
    private readonly updateAccount: UpdateAccount,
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
    return accountBody(account);
  }

  @Patch(':account_id')
  @NeedsUser()
  async update(
    @ActingUser() userId: Id,
    @Param('account_id') accountId: Id,
    @Body() body: UpdateAccountRequest,
  ) {
    const account = await this.updateAccount.execute({
      userId,
      accountId,
      name: body.name,
      openingBalance: body.opening_balance,
    });
    return accountBody(account);
  }

  @Delete(':account_id')
  @HttpCode(204)
  @NeedsUser()
  async delete(@ActingUser() userId: Id, @Param('account_id') accountId: Id): Promise<void> {
    await this.deleteAccount.execute({ userId, accountId });
  }

  @Post(':account_id/close')
  @HttpCode(200)
  @NeedsUser()
  async close(@ActingUser() userId: Id, @Param('account_id') accountId: Id) {
    return accountBody(await this.closeAccount.execute({ userId, accountId }));
  }

  @Post(':account_id/reopen')
  @HttpCode(200)
  @NeedsUser()
  async reopen(@ActingUser() userId: Id, @Param('account_id') accountId: Id) {
    return accountBody(await this.reopenAccount.execute({ userId, accountId }));
  }
}
