import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { transactionDate } from '../../shared/transaction-date.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { addAccount, findAccount } from '../domain/user.js';
import { type AccountView, accountView } from './account-view.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface AddAccountRequest {
  userId: Id;
  /** The Account's name as the User typed it. */
  name: string;
  /** In cents. Below zero when the User owes the money, as on a credit card. */
  openingBalance: number;
}

/** Adds an Account with its opening balance, all or nothing. */
@Injectable()
export class AddAccount {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ userId, name, openingBalance }: AddAccountRequest): Promise<AccountView> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      const id = newId(this.clock, this.random);
      const openedAt = this.clock.now();

      const changed = addAccount(user, { id, name, openedAt });
      // The User comes first, because the opening names the Account.
      await this.users.save(changed);
      await this.ledger.openAccount({
        userId,
        accountId: id,
        openedOn: transactionDate(openedAt, user.timeZone),
        openingBalance,
      });

      const sums = await this.ledger.balancesOf([id]);
      return accountView(changed, findAccount(changed, id), sums);
    });
  }
}
