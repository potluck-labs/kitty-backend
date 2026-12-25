import { Injectable } from '@nestjs/common';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { CategoryRepository } from '../application/category-repository.js';
import type { Category } from '../domain/category.js';

/** The columns of a `Category`, under its field names. */
const CATEGORY_COLUMNS = [
  'id',
  'group_id as groupId',
  'name',
  'name_key as nameKey',
  'sort_order as sortOrder',
] as const;

/** Categories in `categories`. */
@Injectable()
export class KyselyCategoryRepository implements CategoryRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async add(categories: readonly Category[]): Promise<void> {
    if (categories.length === 0) return;
    await this.database
      .get()
      .insertInto('categories')
      .values(
        categories.map((category) => ({
          id: category.id,
          group_id: category.groupId,
          name: category.name,
          name_key: category.nameKey,
          sort_order: category.sortOrder,
        })),
      )
      .execute();
  }

  listForGroup(groupId: Id): Promise<Category[]> {
    return this.database
      .get()
      .selectFrom('categories')
      .select(CATEGORY_COLUMNS)
      .where('group_id', '=', groupId)
      .orderBy('sort_order')
      .execute();
  }

  findById(id: Id): Promise<Category | undefined> {
    return this.database
      .get()
      .selectFrom('categories')
      .select(CATEGORY_COLUMNS)
      .where('id', '=', id)
      .executeTakeFirst();
  }
}
