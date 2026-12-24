import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { closeAccount, findAccount, findRealAccount } from '../domain/user.js';
import { type AccountView, accountView, sumsOf } from './account-view.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface CloseAccountRequest {
  userId: Id;
  accountId: Id;
}

/** Closes one of the User's Accounts. One that is closed already stays as it is. */
@Injectable()
export class CloseAccount {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ userId, accountId }: CloseAccountRequest): Promise<AccountView> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      // Found before its balance is read, so nothing of another User's Account is.
      const account = findRealAccount(user, accountId);
      const sums = await this.ledger.balancesOf([accountId]);
      const { balance } = sumsOf(user, account, sums);

      const changed = closeAccount(user, { id: accountId, balance, closedAt: this.clock.now() });
      await this.users.save(changed);
      return accountView(changed, findAccount(changed, accountId), sums);
    });
  }
}
