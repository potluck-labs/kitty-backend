import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddPlaceholderMember } from '../../src/groups/application/add-placeholder-member.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { RenameMember } from '../../src/groups/application/rename-member.js';
import { inviteCodeOf } from '../../src/groups/domain/group.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { newGroupIn } from '../support/groups.js';
import { overlapWritingGroup } from '../support/overlap.js';

/** Renaming Members with the real database adapters, logged in as `kitty_app`. */
describe('renaming a Member against Postgres', () => {
  let backend: Backend;

  beforeAll(async () => {
    backend = await startBackend();
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** A Group that a new User made, with the Placeholder Member Dad. */
  async function setUp() {
    const { userId, groupId } = await newGroupIn(backend);
    const add = (name: string) =>
      backend.get(AddPlaceholderMember).execute({ userId, groupId, name });
    const { id: dadId } = await add('Dad');
    const load = async () => {
      const group = await backend.get<GroupRepository>(GROUP_REPOSITORY).findById(groupId);
      if (group === undefined) throw new Error('There is no such Group.');
      return group;
    };
    const anaId = (await load()).members.find((member) => member.userId === userId)?.id ?? '';
    /** Renames a Member as the maker, on this repository when one is given. */
    const rename = (
      memberId: Id,
      name: string,
      groups = backend.get<GroupRepository>(GROUP_REPOSITORY),
    ) =>
      new RenameMember(groups, backend.get<UnitOfWork>(UNIT_OF_WORK)).execute({
        userId,
        groupId,
        memberId,
        name,
      });
    /** A new User with this first name joins the Group. */
    const join = async (firstName: string) => {
      const inviteCode = inviteCodeOf(await load());
      const { userId: joiner } = await backend.get(SignUp).execute({
        channel: 'telegram',
        channelUserId: newActor(),
        username: undefined,
        noticeVersion: 1,
        firstName,
      });
      return () =>
        backend.get(JoinGroup).execute({
          userId: joiner,
          channel: 'telegram',
          inviteCode,
          firstName,
          lastInitial: 'N',
        });
    };
    return { anaId, dadId, add, load, rename, join };
  }

  it('stores the new name and match key of a User Member and a Placeholder Member', async () => {
    const { anaId, dadId, load, rename } = await setUp();
    const before = await load();

    await rename(anaId, 'Anna');
    await rename(dadId, 'Father');

    expect(await load()).toEqual({
      ...before,
      members: before.members.map((member) =>
        member.id === anaId
          ? { ...member, name: 'Anna', nameKey: 'anna' }
          : { ...member, name: 'Father', nameKey: 'father' },
      ),
    });
  });

  it('writes no Notification', async () => {
    const { anaId, dadId, rename, join } = await setUp();
    // The join tells Ana, so a rename that told someone would have someone to tell.
    await (
      await join('Ben')
    )();
    const lease = () => backend.get(LeaseNotifications).execute({ channel: 'telegram', limit: 50 });
    expect(await lease()).not.toEqual([]);

    await rename(anaId, 'Anna');
    await rename(dadId, 'Father');

    expect(await lease()).toEqual([]);
  });

  it('refuses the second of two renames to matching names at once', async () => {
    const { anaId, dadId, load, rename } = await setUp();

    const [first, second] = await overlapWritingGroup(
      backend,
      (pausing) => rename(anaId, 'Sam', pausing),
      () => rename(dadId, 'SAM').catch((error: unknown) => error),
    );

    // The second waited for the first, so it saw the name.
    expect(first).toMatchObject({ id: anaId, name: 'Sam' });
    expect(second).toMatchObject({ code: 'name_taken' });
    expect((await load()).members).toMatchObject([{ name: 'Sam' }, { name: 'Dad' }]);
  });

  it('keeps the new name and the new Member when someone joins during a rename', async () => {
    const { dadId, load, rename, join } = await setUp();
    const benJoins = await join('Ben');

    const [, joined] = await overlapWritingGroup(
      backend,
      (pausing) => rename(dadId, 'Ben', pausing),
      benJoins,
    );

    // The join waited for the rename, so it saw that "Ben" was taken.
    expect(joined.member.name).toBe('Ben N.');
    expect((await load()).members).toMatchObject([
      { name: 'Ana' },
      { id: dadId, name: 'Ben' },
      { name: 'Ben N.' },
    ]);
  });

  it('keeps the new name and the new Placeholder Member when one is added during a rename', async () => {
    const { anaId, load, rename, add } = await setUp();

    await overlapWritingGroup(
      backend,
      (pausing) => rename(anaId, 'Anna', pausing),
      () => add('Mum'),
    );

    expect((await load()).members).toMatchObject([
      { id: anaId, name: 'Anna' },
      { name: 'Dad' },
      { name: 'Mum' },
    ]);
  });
});
