import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { defaultCategories } from '../domain/category.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';

/** What other modules may ask of the ledger module (ADR 0007). */
@Injectable()
export class LedgerFrontDesk {
  constructor(
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  /** Creates the default Categories of a new Group. */
  async createDefaultCategories(groupId: Id): Promise<void> {
    await this.categories.add(defaultCategories(groupId, () => newId(this.clock, this.random)));
  }

  /** A Group's Categories in their order. */
  async categoriesOf(groupId: Id): Promise<{ id: Id; name: string }[]> {
    const categories = await this.categories.listForGroup(groupId);
    return categories.map(({ id, name }) => ({ id, name }));
  }
}
