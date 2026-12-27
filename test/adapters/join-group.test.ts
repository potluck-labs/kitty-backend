import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetGroup } from '../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { InviteCodeUnknown } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlapWritingGroup } from '../support/overlap.js';

/** Joining a Group with the real database adapters, logged in as `kitty_app`. */
describe('joining a Group against Postgres', () => {
  let backend: Backend;
  let nextChannelUserId = 9001;

  beforeAll(async () => {
    backend = await startBackend();
  });

  afterAll(async () => {
    await backend.stop();
  });

  async function signUp(): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    return userId;
  }

  /** A Group that a new User made. */
  async function newGroup(name = 'Flat 3B') {
    const maker = await signUp();
    const { id: groupId } = await backend
      .get(CreateGroup)
      .execute({ userId: maker, channel: 'telegram', name });
    const inviteCode = await backend.get(GetInviteCode).execute({ userId: maker, groupId });
    return { maker, groupId, inviteCode };
  }

  function join(userId: Id, inviteCode: string, useCase = backend.get(JoinGroup)) {
    return useCase.execute({
      userId,
      channel: 'telegram',
      inviteCode,
      firstName: 'Ben',
      lastInitial: null,
    });
  }

  /** The same as `join`, on this repository. */
  function joinOn(groups: GroupRepository, userId: Id, inviteCode: string) {
    const useCase = new JoinGroup(
      groups,
      backend.get(UsersFrontDesk),
      backend.get(NotificationsFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    );
    return join(userId, inviteCode, useCase);
  }

  /** What the work was refused with. */
  function refusalOf(work: Promise<unknown>): Promise<unknown> {
    return work.then(
      () => 'It was not refused.',
      (error: unknown) => error,
    );
  }

  it('stores the new Member, whom both then read', async () => {
    const { maker, groupId, inviteCode } = await newGroup();
    const ben = await signUp();

    const { member } = await join(ben, inviteCode);

    for (const userId of [maker, ben]) {
      const group = await backend.get(GetGroup).execute({ userId, groupId, channel: 'telegram' });
      expect(group.members).toMatchObject([{ name: 'Ana' }, { id: member.id, name: 'Ben' }]);
    }
  });

  it('refuses a revoked code, the code of an ended Group, and text that is no code', async () => {
    const database = backend.get<Kysely<Database>>(DATABASE);
    const revoked = await newGroup();
    await database
      .updateTable('invite_codes')
      .set({ revoked_at: new Date() })
      .where('code', '=', revoked.inviteCode)
      .execute();
    const ended = await newGroup();
    await database
      .updateTable('groups')
      .set({ ended_at: new Date() })
      .where('id', '=', ended.groupId)
      .execute();
    const ben = await signUp();

    // Postgres refuses text with a NUL character.
    for (const code of [revoked.inviteCode, ended.inviteCode, 'lisbon', 'lis\u0000bon']) {
      await expect(join(ben, code)).rejects.toThrow(InviteCodeUnknown);
    }
  });

  it('gives two Users with the same first name two names when they join at once', async () => {
    const { groupId, inviteCode } = await newGroup();
    const [ben, otherBen] = [await signUp(), await signUp()];

    const joined = await overlapWritingGroup(
      backend,
      (pausing) => joinOn(pausing, ben, inviteCode),
      () => join(otherBen, inviteCode),
    );

    expect(joined.map(({ member }) => member.name)).toEqual(['Ben', 'Ben 2']);
    const group = await backend
      .get(GetGroup)
      .execute({ userId: ben, groupId, channel: 'telegram' });
    expect(group.members.map(({ name }) => name)).toEqual(['Ana', 'Ben', 'Ben 2']);
  });

  it('stops at 50 Members when two Users join at once', async () => {
    const { maker, groupId, inviteCode } = await newGroup();
    // The maker is the first, so this leaves room for one more.
    for (let number = 2; number <= 49; number++) await join(await signUp(), inviteCode);
    const [ben, otherBen] = [await signUp(), await signUp()];

    const [fiftieth, refusal] = await overlapWritingGroup(
      backend,
      (pausing) => joinOn(pausing, ben, inviteCode),
      () => refusalOf(join(otherBen, inviteCode)),
    );

    expect(fiftieth.member.name).toBe('Ben 49');
    expect(refusal).toMatchObject({ code: 'limit_reached', limit: 'group_members' });
    const group = await backend
      .get(GetGroup)
      .execute({ userId: maker, groupId, channel: 'telegram' });
    expect(group.members).toHaveLength(50);
  });

  it('stops at 50 Groups when one User joins two Groups at once', async () => {
    const ben = await signUp();
    // The Personal Group is the first, so this leaves room for one more.
    for (let number = 2; number <= 49; number++) {
      await backend
        .get(CreateGroup)
        .execute({ userId: ben, channel: 'telegram', name: `Group ${number}` });
    }
    const [flat, trip] = [await newGroup(), await newGroup('Lisbon trip')];

    const [fiftieth, refusal] = await overlapWritingGroup(
      backend,
      (pausing) => joinOn(pausing, ben, flat.inviteCode),
      () => refusalOf(join(ben, trip.inviteCode)),
    );

    expect(fiftieth.group.name).toBe('Flat 3B');
    expect(refusal).toMatchObject({ code: 'limit_reached', limit: 'user_groups' });
    const groups = await backend.get<GroupRepository>(GROUP_REPOSITORY).listForUser(ben);
    expect(groups).toHaveLength(50);
  });
});
