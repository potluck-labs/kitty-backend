import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { AddAccount } from '../../application/add-account.js';

/** The body of `POST /v1/me/accounts`. The request check has held it to `CreateAccountRequest`. */
interface CreateAccountRequest {
  name: string;
  /** In cents. 0 when it is left out. */
  opening_balance?: number;
}

/** `POST /v1/me/accounts`: adds an Account for the acting User. */
@Controller('v1/me/accounts')
export class AccountsController {
  constructor(private readonly addAccount: AddAccount) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(@ActingUser() userId: Id, @Body() body: CreateAccountRequest) {
    const account = await this.addAccount.execute({
      userId,
      name: body.name,
      openingBalance: body.opening_balance ?? 0,
    });
    // The contract's `Account`. A new one is open, and never Untracked money.
    return {
      id: account.id,
      name: account.name,
      balance: account.balance,
      opening_balance: account.openingBalance,
      is_default: account.isDefault,
      is_untracked: false,
      closed_at: null,
    };
  }
}
