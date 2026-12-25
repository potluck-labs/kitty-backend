import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { chooseDefaultAccount, findAccount } from '../domain/user.js';
import { type AccountView, accountView } from './account-view.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface SetDefaultAccountRequest {
  userId: Id;
  accountId: Id;
}

/** Makes one of the User's Accounts their Default Account. The old one stays as an ordinary one. */
@Injectable()
export class SetDefaultAccount {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({ userId, accountId }: SetDefaultAccountRequest): Promise<AccountView> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      const changed = chooseDefaultAccount(user, accountId);
      await this.users.save(changed);
      const sums = await this.ledger.balancesOf([accountId]);
      return accountView(changed, findAccount(changed, accountId), sums);
    });
  }
}
