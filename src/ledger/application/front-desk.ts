import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { type NewAccountOpening, openAccount } from '../domain/account-opening.js';
import { newBook } from '../domain/book.js';
import { defaultCategories } from '../domain/category.js';
import { ACCOUNT_BALANCES, type AccountBalances, type AccountSums } from './account-balances.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';

export interface OpenAccountRequest extends NewAccountOpening {
  /** The User the Account belongs to. */
  readonly userId: Id;
}

/** What other modules may ask of the ledger module (ADR 0007). */
@Injectable()
export class LedgerFrontDesk {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(ACCOUNT_BALANCES) private readonly balances: AccountBalances,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  /** Creates the default Categories of a new Group. */
  async createDefaultCategories(groupId: Id): Promise<void> {
    await this.categories.add(defaultCategories(groupId, this.newId));
  }

  /** A Group's Categories in their order. */
  async categoriesOf(groupId: Id): Promise<{ id: Id; name: string }[]> {
    const categories = await this.categories.listForGroup(groupId);
    return categories.map(({ id, name }) => ({ id, name }));
  }

  /**
   * Writes a new Account's opening balance into its User's Book, also when it is 0. Creates the
   * Book for a User who has none yet. Run it in the unit of work that saves the Account.
   */
  async openAccount({ userId, ...opening }: OpenAccountRequest): Promise<void> {
    const book = await this.books.addIfMissing(newBook(userId, this.newId));
    await this.books.addOpening(openAccount(book, opening, this.newId));
  }

  /**
   * The Account balances and opening balances of these Accounts, by Account id. An Account with
   * no Postings is not in the map.
   */
  balancesOf(accountIds: readonly Id[]): Promise<Map<Id, AccountSums>> {
    return this.balances.balancesOf(accountIds);
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
