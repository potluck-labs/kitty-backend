import type { Id } from '../../shared/ids.js';
import type { Category } from '../domain/category.js';

/** Saves and lists Categories. */
export interface CategoryRepository {
  /** Saves new Categories. */
  add(categories: readonly Category[]): Promise<void>;
  /** A Group's Categories in their order. */
  listForGroup(groupId: Id): Promise<Category[]>;
}

export const CATEGORY_REPOSITORY = Symbol('CategoryRepository');
