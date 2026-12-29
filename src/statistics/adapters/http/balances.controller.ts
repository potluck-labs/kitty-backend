import { Controller, Get, Param } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { GetGroupBalances } from '../../application/get-group-balances.js';
import { GetMyBalances } from '../../application/get-my-balances.js';

/**
 * `GET /v1/groups/{group_id}/balances` and `GET /v1/me/balances`: who owes whom in a Group, and
 * what the acting User owes or is owed in each of theirs. The lines already have the contract's
 * field names.
 */
@Controller('v1')
export class BalancesController {
  constructor(
    private readonly getGroupBalances: GetGroupBalances,
    private readonly getMyBalances: GetMyBalances,
  ) {}

  @Get('groups/:group_id/balances')
  @NeedsUser()
  async ofGroup(@ActingUser() userId: Id, @Param('group_id') groupId: Id) {
    return { lines: await this.getGroupBalances.execute({ userId, groupId }) };
  }

  @Get('me/balances')
  @NeedsUser()
  async mine(@ActingUser() userId: Id) {
    return { lines: await this.getMyBalances.execute({ userId }) };
  }
}
