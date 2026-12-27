import type { Id } from '../../shared/ids.js';
import type { Group } from '../domain/group.js';

/** Saves and loads Groups whole, with their current Members (ADR 0007). */
export interface GroupRepository {
  /** Saves a new Group with its Members. */
  add(group: Group): Promise<void>;
  /** The Group with this id, or undefined when there is none or it has ended. */
  findById(id: Id): Promise<Group | undefined>;
  /**
   * Every Group that hasn't ended and where the User is a current Member, the oldest first.
   */
  listForUser(userId: Id): Promise<Group[]>;
}

export const GROUP_REPOSITORY = Symbol('GroupRepository');
