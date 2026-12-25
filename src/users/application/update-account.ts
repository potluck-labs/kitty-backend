import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { findRealAccount, renameAccount } from '../domain/user.js';
import { type AccountView, accountView } from './account-view.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface UpdateAccountRequest {
  userId: Id;
  accountId: Id;
  /** The new name as the User typed it, or undefined to keep the name. */
  name?: string | undefined;
  /** The new amount in cents, or undefined to keep the opening balance. */
  openingBalance?: number | undefined;
}

/** Renames an Account, changes its opening balance, or both, all or nothing. */
@Injectable()
export class UpdateAccount {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({ userId, accountId, name, openingBalance }: UpdateAccountRequest): Promise<AccountView> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      const changed = name === undefined ? user : renameAccount(user, accountId, name);
      const account = findRealAccount(changed, accountId);
      await this.users.save(changed);
      if (openingBalance !== undefined) {
        await this.ledger.changeOpeningBalance({ accountId, openingBalance });
      }

      return accountView(changed, account, await this.ledger.balancesOf([accountId]));
    });
  }
}
