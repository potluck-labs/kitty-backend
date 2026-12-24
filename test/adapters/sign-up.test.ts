import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { ACCOUNT_BALANCES } from '../../src/ledger/application/account-balances.js';
import { BOOK_REPOSITORY } from '../../src/ledger/application/book-repository.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { systemClock } from '../../src/shared/clock.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { PRIVACY_NOTICES } from '../../src/users/application/privacy-notices.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';
import { type Backend, startBackend } from '../support/backend.js';

/** Sign-up with the real database adapters, logged in as `kitty_app`, as the backend runs. */
describe('sign-up against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;
  let groups: GroupRepository;
  let categories: CategoryRepository;

  beforeAll(async () => {
    backend = await startBackend();
    users = backend.get(USER_REPOSITORY);
    groups = backend.get(GROUP_REPOSITORY);
    categories = backend.get(CATEGORY_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  describe('leaves no rows from a sign-up that fails', () => {
    /**
     * Passes every call through to a real repository and keeps what `add` saved. With `fails`,
     * `add` throws after it has written its rows.
     */
    function watched<R extends { add(value: never): Promise<void> }>(
      repository: R,
      fails: boolean,
    ): { repository: R; added: Parameters<R['add']>[0][] } {
      const added: Parameters<R['add']>[0][] = [];
      const proxy = new Proxy(repository, {
        get(target, property, receiver) {
          if (property !== 'add') return Reflect.get(target, property, receiver) as unknown;
          return async (value: Parameters<R['add']>[0]) => {
            await target.add(value);
            added.push(value);
            if (fails) throw new Error('The step failed after writing its rows.');
          };
        },
      });
      return { repository: proxy, added };
    }

    it.each(['the User', 'the Personal Group', 'the default Categories'] as const)(
      'when the step that saves %s fails',
      async (step) => {
        const user = watched(users, step === 'the User');
        const group = watched(groups, step === 'the Personal Group');
        const category = watched(categories, step === 'the default Categories');
        const signUp = new SignUp(
          user.repository,
          new GroupsFrontDesk(group.repository, systemClock, systemRandom),
          new LedgerFrontDesk(
            category.repository,
            backend.get(BOOK_REPOSITORY),
            backend.get(ACCOUNT_BALANCES),
            systemClock,
            systemRandom,
          ),
          backend.get<UnitOfWork>(UNIT_OF_WORK),
          backend.get<readonly PrivacyNotice[]>(PRIVACY_NOTICES),
          systemClock,
          systemRandom,
        );
        const channelUserId = `fails-at-${step}`;

        const signingUp = signUp.execute({
          channel: 'telegram',
          channelUserId,
          username: 'ben',
          noticeVersion: 1,
          firstName: 'Ben',
        });

        await expect(signingUp).rejects.toThrow('The step failed after writing its rows.');
        const [newUser] = user.added;
        if (newUser === undefined) throw new Error('Sign-up saved no User.');
        expect(await users.idOfChannelIdentity('telegram', channelUserId)).toBeUndefined();
        expect(await users.findById(newUser.id)).toBeUndefined();
        expect(await groups.findById(newUser.personalGroupId)).toBeUndefined();
        expect(await categories.listForGroup(newUser.personalGroupId)).toEqual([]);
      },
    );
  });
});
