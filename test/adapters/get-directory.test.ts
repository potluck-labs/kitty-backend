import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { Contract } from '../../src/contract/contract.js';
import { DATABASE, type Database } from '../../src/database/database.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { systemClock } from '../../src/shared/clock.js';
import { type Id, newId } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { type Directory, GetDirectory } from '../../src/users/application/get-directory.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

const LONG_AGO = new Date('2026-12-01T09:00:00.000Z');

/** Each person has their own Channel user id, so the tests don't depend on each other. */
let nextChannelUserId = 9001;

/**
 * The directory with the real database adapters, logged in as `kitty_app`. No endpoint makes a
 * shared Group, ends one, or deletes an Account yet, so the tests write those rows themselves.
 */
describe('the directory against Postgres', () => {
  let postgres: StartedPostgreSqlContainer;
  let moduleRef: TestingModule;
  let database: Kysely<Database>;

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
    database = get(DATABASE);
  });

  afterAll(async () => {
    await moduleRef.close();
    await postgres.stop();
  });

  async function signUp(firstName: string, username?: string): Promise<Id> {
    const { userId } = await get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username,
      noticeVersion: 1,
      firstName,
    });
    return userId;
  }

  function directoryOf(userId: Id): Promise<Directory> {
    return get(GetDirectory).execute({ userId, channel: 'telegram' });
  }

  /** A shared Group of these Users. The first one is its Group owner. */
  async function sharedGroup(
    name: string,
    groupOwner: { userId: Id; name: string },
    ...others: { userId: Id; name: string }[]
  ): Promise<Id> {
    const id = newId(systemClock, systemRandom);
    // The key that says the Group owner is a Member is checked at commit.
    await get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(() =>
      get<GroupRepository>(GROUP_REPOSITORY).add({
        id,
        name,
        ownerUserId: groupOwner.userId,
        personalUserId: null,
        members: [groupOwner, ...others].map((member) => ({
          id: newId(systemClock, systemRandom),
          userId: member.userId,
          name: member.name,
          nameKey: member.name.toLowerCase(),
        })),
      }),
    );
    return id;
  }

  it('lists every current Group with its current Members, but not to a Member who left', async () => {
    const ana = await signUp('Ana', 'ana');
    const ben = await signUp('Ben');
    const cem = await signUp('Cem', 'cem');
    const flat = await sharedGroup(
      'Flat',
      { userId: ana, name: 'Ana' },
      { userId: ben, name: 'Ben' },
      { userId: cem, name: 'Cem' },
    );
    await database
      .updateTable('members')
      .set({ left_at: LONG_AGO })
      .where('group_id', '=', flat)
      .where('user_id', '=', cem)
      .execute();

    const { groups } = await directoryOf(ana);

    expect(groups).toMatchObject([
      { name: 'Personal', isPersonal: true, members: [{ name: 'Ana', isMe: true }] },
      { id: flat, name: 'Flat', isPersonal: false },
    ]);
    // Members made in the same millisecond have no fixed order.
    expect(groups[1]?.members).toHaveLength(2);
    expect(groups[1]?.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Ana', username: 'ana', isMe: true }),
        expect.objectContaining({ name: 'Ben', username: null, isMe: false }),
      ]),
    );
    expect((await directoryOf(cem)).groups.map(({ name }) => name)).toEqual(['Personal']);
  });

  it('leaves out a Group that ended', async () => {
    const dana = await signUp('Dana', 'dana');
    const trip = await sharedGroup('Trip', { userId: dana, name: 'Dana' });
    await database
      .updateTable('groups')
      .set({ ended_at: LONG_AGO })
      .where('id', '=', trip)
      .execute();

    const { groups } = await directoryOf(dana);

    expect(groups.map(({ name }) => name)).toEqual(['Personal']);
  });

  it("lists a Group's Categories in their order, not the order they were saved in", async () => {
    const eva = await signUp('Eva', 'eva');
    const band = await sharedGroup('Band', { userId: eva, name: 'Eva' });
    const category = (name: string, sortOrder: number) => ({
      id: newId(systemClock, systemRandom),
      groupId: band,
      name,
      nameKey: name.toLowerCase(),
      sortOrder,
    });
    await get<CategoryRepository>(CATEGORY_REPOSITORY).add([
      category('Studio', 2),
      category('Van', 0),
      category('Strings', 1),
    ]);

    const { groups } = await directoryOf(eva);

    expect(groups[1]?.categories.map(({ name }) => name)).toEqual(['Van', 'Strings', 'Studio']);
  });

  it('marks a Closed Account and leaves out a deleted one', async () => {
    const finn = await signUp('Finn', 'finn');
    const account = (name: string) => ({
      id: newId(systemClock, systemRandom),
      user_id: finn,
      name,
      name_key: name.toLowerCase(),
    });
    const cash = account('Cash');
    await database
      .insertInto('accounts')
      .values([
        cash,
        { ...account('Bank'), closed_at: LONG_AGO },
        { ...account('Csah'), deleted_at: LONG_AGO },
      ])
      .execute();
    await database
      .updateTable('users')
      .set({ default_account_id: cash.id })
      .where('id', '=', finn)
      .execute();

    const { accounts } = await directoryOf(finn);

    expect(accounts).toHaveLength(3);
    expect(accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Untracked', isUntracked: true, isClosed: false }),
        expect.objectContaining({ name: 'Cash', isDefault: true, isClosed: false }),
        expect.objectContaining({ name: 'Bank', isDefault: false, isClosed: true }),
      ]),
    );
  });
});
