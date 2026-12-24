import { Inject, Injectable } from '@nestjs/common';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { transactionDate } from '../../shared/transaction-date.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { addAccount } from '../domain/user.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface AddAccountRequest {
  userId: Id;
  /** The Account's name as the User typed it. */
  name: string;
  /** In cents. Below zero when the User owes the money, as on a credit card. */
  openingBalance: number;
}

/** A new Account. It is open, and it is never Untracked money. */
export interface AddedAccount {
  id: Id;
  name: string;
  /** The sum of the Account's Postings, in cents. */
  balance: number;
  openingBalance: number;
  isDefault: boolean;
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

  execute({ userId, name, openingBalance }: AddAccountRequest): Promise<AddedAccount> {
    return this.unitOfWork.allOrNothing(async () => {
      // Two requests at once would each see the Accounts without the other's, and could together
      // break the limit, the unique names, or the one Default Account. So the second waits here.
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

      const balance = (await this.ledger.balancesOf([id])).get(id);
      if (balance === undefined) throw new Error('The new Account has no Postings.');
      return { id, name, balance, openingBalance, isDefault: changed.defaultAccountId === id };
    });
  }
}
