import type { Id } from '../../shared/ids.js';
import type { Group } from '../domain/group.js';

/** Saves and loads Groups whole, with their Members (ADR 0007). */
export interface GroupRepository {
  /** Saves a new Group with its Members. */
  add(group: Group): Promise<void>;
  findById(id: Id): Promise<Group | undefined>;
}

export const GROUP_REPOSITORY = Symbol('GroupRepository');
