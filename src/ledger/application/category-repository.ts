import type { Id } from '../../shared/ids.js';
import type { Category } from '../domain/category.js';

/** Saves and loads Categories. */
export interface CategoryRepository {
  /** Saves new Categories. */
  add(categories: readonly Category[]): Promise<void>;
  /** A Group's Categories in their order. */
  listForGroup(groupId: Id): Promise<Category[]>;
  /** The Category with this id, whichever Group it belongs to, or undefined. */
  findById(id: Id): Promise<Category | undefined>;
}

export const CATEGORY_REPOSITORY = Symbol('CategoryRepository');
