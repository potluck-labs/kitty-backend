import type { Id } from '../../shared/ids.js';
import type { User } from '../domain/user.js';
import type { UserRepository } from './user-repository.js';

/** The acting User, to read. A use case that changes them uses `lockActingUser`. */
export async function findActingUser(users: UserRepository, id: Id): Promise<User> {
  return existing(await users.findById(id));
}

/**
 * The acting User, whom the caller found a moment ago, to change and save in this unit of work.
 * Holds them until it ends (local ADR 0008).
 */
export async function lockActingUser(users: UserRepository, id: Id): Promise<User> {
  return existing(await users.lockById(id));
}

function existing(user: User | undefined): User {
  // Nothing deletes Users yet, so this is a bug in the backend.
  if (user === undefined) throw new Error('The acting User does not exist.');
  return user;
}
