import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { deleteAccount, findRealAccount } from '../domain/user.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface DeleteAccountRequest {
  userId: Id;
  accountId: Id;
}

/** Deletes one of the User's Accounts for good. Its Postings stay (ADR 0004). */
@Injectable()
export class DeleteAccount {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ userId, accountId }: DeleteAccountRequest): Promise<void> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      // Found before the ledger is asked about it, so nothing of another User's Account is read.
      findRealAccount(user, accountId);
      const hasTransactions = await this.ledger.hasTransactions(accountId);

      await this.users.save(
        deleteAccount(user, { id: accountId, hasTransactions, deletedAt: this.clock.now() }),
      );
    });
  }
}
