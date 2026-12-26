import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { findAccount, reopenAccount } from '../domain/user.js';
import { type AccountView, accountView } from './account-view.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface ReopenAccountRequest {
  userId: Id;
  accountId: Id;
}

/** Reopens one of the User's Closed Accounts. One that is open already stays as it is. */
@Injectable()
export class ReopenAccount {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({ userId, accountId }: ReopenAccountRequest): Promise<AccountView> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      const changed = reopenAccount(user, accountId);
      await this.users.save(changed);

      const sums = await this.ledger.balancesOf([accountId]);
      return accountView(changed, findAccount(changed, accountId), sums);
    });
  }
}
