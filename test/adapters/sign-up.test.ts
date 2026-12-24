import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { Contract } from '../../src/contract/contract.js';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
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
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/** Sign-up with the real database adapters, logged in as `kitty_app`, as the backend runs. */
describe('sign-up against Postgres', () => {
  let postgres: StartedPostgreSqlContainer;
  let moduleRef: TestingModule;
  let users: UserRepository;
  let groups: GroupRepository;
  let categories: CategoryRepository;

  function get<T>(token: symbol | (abstract new (...args: never[]) => T)): T {
    return moduleRef.get<T>(token, { strict: false });
  }

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          databaseUrl: await appDatabaseUrl(postgres),
          contract: new Contract(),
          clock: systemClock,
          random: systemRandom,
        }),
      ],
    }).compile();
    await moduleRef.init();
    users = get(USER_REPOSITORY);
    groups = get(GROUP_REPOSITORY);
    categories = get(CATEGORY_REPOSITORY);
  });

  afterAll(async () => {
    await moduleRef.close();
    await postgres.stop();
  });

  // `GET /v1/me/directory` shows the Personal Group, but Untracked money and its balance need
  // `GET /v1/me/accounts`. This test moves to the HTTP level once that endpoint exists. Until then
  // it reads the rows through the database adapters.
  it('Ana starts the bot and taps "I agree"', async () => {
    const signUp = get(SignUp);

    const { userId, personalGroup } = await signUp.execute({
      channel: 'telegram',
      channelUserId: '7001',
      username: 'ana',
      noticeVersion: 1,
      firstName: 'Ana',
    });

    const ana = await users.findById(userId);
    expect(ana?.personalGroupId).toBe(personalGroup.id);
    expect(ana?.defaultAccountId).toBeNull();
    expect(ana?.accounts).toEqual([
      { id: ana?.untrackedMoneyId, name: 'Untracked', nameKey: 'untracked', closedAt: null },
    ]);
    expect(ana?.channelIdentities).toMatchObject([
      { channel: 'telegram', channelUserId: '7001', username: 'ana' },
    ]);
    expect(ana?.noticeAcceptances).toMatchObject([{ version: 1 }]);

    const group = await groups.findById(personalGroup.id);
    expect(group).toMatchObject({
      name: 'Personal',
      ownerUserId: userId,
      personalUserId: userId,
      members: [{ userId, name: 'Ana', nameKey: 'ana' }],
    });
    expect(await categories.listForGroup(personalGroup.id)).toHaveLength(11);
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
          new LedgerFrontDesk(category.repository, systemClock, systemRandom),
          get<UnitOfWork>(UNIT_OF_WORK),
          get<readonly PrivacyNotice[]>(PRIVACY_NOTICES),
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
