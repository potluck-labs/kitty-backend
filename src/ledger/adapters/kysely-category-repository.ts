import { Injectable } from '@nestjs/common';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { CategoryRepository } from '../application/category-repository.js';
import type { Category } from '../domain/category.js';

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

  async listForGroup(groupId: Id): Promise<Category[]> {
    const rows = await this.database
      .get()
      .selectFrom('categories')
      .select(['id', 'group_id', 'name', 'name_key', 'sort_order'])
      .where('group_id', '=', groupId)
      .orderBy('sort_order')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      groupId: row.group_id,
      name: row.name,
      nameKey: row.name_key,
      sortOrder: row.sort_order,
    }));
  }
}
