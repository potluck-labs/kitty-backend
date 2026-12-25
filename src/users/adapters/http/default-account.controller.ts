import { Body, Controller, Put } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { SetDefaultAccount } from '../../application/set-default-account.js';
import { accountBody } from './accounts.controller.js';

/**
 * The body of `PUT /v1/me/default-account`. The request check has held it to
 * `SetDefaultAccountRequest`.
 */
interface SetDefaultAccountRequest {
  account_id: Id;
}

/** `PUT /v1/me/default-account`: the acting User chooses their Default Account. */
@Controller('v1/me/default-account')
export class DefaultAccountController {
  constructor(private readonly setDefaultAccount: SetDefaultAccount) {}

  @Put()
  @NeedsUser()
  async set(@ActingUser() userId: Id, @Body() body: SetDefaultAccountRequest) {
    return accountBody(
      await this.setDefaultAccount.execute({ userId, accountId: body.account_id }),
    );
  }
}
