import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { systemClock } from '../../src/shared/clock.js';
import { newId } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';

/** Finding one Category with the real database adapter, logged in as `kitty_app`. */
describe('finding a Category against Postgres', () => {
  let backend: Backend;
  let categories: CategoryRepository;

  beforeAll(async () => {
    backend = await startBackend();
    categories = backend.get(CATEGORY_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  it('gives the Category with its Group', async () => {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: '1001',
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const ana = await backend.get<UserRepository>(USER_REPOSITORY).findById(userId);
    const groupId = ana?.personalGroupId ?? '';
    const all = await categories.listForGroup(groupId);
    const id = all.find(({ name }) => name === 'Eating out')?.id ?? '';

    expect(await categories.findById(id)).toEqual({
      id,
      groupId,
      name: 'Eating out',
      nameKey: 'eatingout',
      sortOrder: 1,
    });
  });

  it('gives undefined for an id that no Category has', async () => {
    expect(await categories.findById(newId(systemClock, systemRandom))).toBeUndefined();
  });
});
