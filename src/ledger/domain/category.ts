import type { Id } from '../../shared/ids.js';
import { matchKey } from '../../shared/match-key.js';

/** The label that says what an Expense was for. Each Group has its own Categories. */
export interface Category {
  readonly id: Id;
  readonly groupId: Id;
  readonly name: string;
  readonly nameKey: string;
  /** A Group's Categories list in this order. */
  readonly sortOrder: number;
}

/** The Categories every new Group gets, in this order. They are stored in English. */
export const DEFAULT_CATEGORY_NAMES = [
  'Groceries',
  'Eating out',
  'Household',
  'Rent',
  'Utilities',
  'Transport',
  'Travel',
  'Entertainment',
  'Shopping',
  'Gifts',
  'Other',
] as const;

/** A Group's default Categories. `newId` gives each one its id. */
export function defaultCategories(groupId: Id, newId: () => Id): Category[] {
  return DEFAULT_CATEGORY_NAMES.map((name, sortOrder) => ({
    id: newId(),
    groupId,
    name,
    nameKey: matchKey(name),
    sortOrder,
  }));
}
