import type { Id } from '../../shared/ids.js';
import type { User } from '../domain/user.js';
import type { UserRepository } from './user-repository.js';

/** The acting User, whom the caller found a moment ago. */
export async function findActingUser(users: UserRepository, id: Id): Promise<User> {
  return existing(await users.findById(id));
}

/** The acting User, held until the unit of work ends, as `lockById` does. */
export async function lockActingUser(users: UserRepository, id: Id): Promise<User> {
  return existing(await users.lockById(id));
}

function existing(user: User | undefined): User {
  // Nothing deletes Users yet, so this is a bug in the backend.
  if (user === undefined) throw new Error('The acting User does not exist.');
  return user;
}
