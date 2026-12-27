import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetGroup } from '../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import type { GroupRepository } from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { RenameGroup } from '../../src/groups/application/rename-group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlapWritingGroup } from '../support/overlap.js';

/** Renaming a Group with the real database adapters, logged in as `kitty_app`. */
describe('renaming a Group against Postgres', () => {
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

  /** A Group that a new User made, and another User who isn't in it yet. */
  async function setUp() {
    const maker = await signUp();
    const { id: groupId } = await backend
      .get(CreateGroup)
      .execute({ userId: maker, channel: 'telegram', name: 'Flat 3B' });
    const inviteCode = await backend.get(GetInviteCode).execute({ userId: maker, groupId });
    const ben = await signUp();
    /** Renames the Group as its maker, on this repository when one is given. */
    const rename = (name: string, groups?: GroupRepository) =>
      renameGroup(groups).execute({ userId: maker, channel: 'telegram', groupId, name });
    /** Ben joins the Group, on this repository when one is given. */
    const join = (groups?: GroupRepository) =>
      joinGroup(groups).execute({
        userId: ben,
        channel: 'telegram',
        inviteCode,
        firstName: 'Ben',
        lastInitial: null,
      });
    const read = () =>
      backend.get(GetGroup).execute({ userId: maker, groupId, channel: 'telegram' });
    return { rename, join, read };
  }

  function renameGroup(groups?: GroupRepository): RenameGroup {
    if (groups === undefined) return backend.get(RenameGroup);
    return new RenameGroup(
      groups,
      backend.get(UsersFrontDesk),
      backend.get(NotificationsFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
    );
  }

  function joinGroup(groups?: GroupRepository): JoinGroup {
    if (groups === undefined) return backend.get(JoinGroup);
    return new JoinGroup(
      groups,
      backend.get(UsersFrontDesk),
      backend.get(NotificationsFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    );
  }

  it('stores the new name', async () => {
    const { rename, read } = await setUp();

    await rename('Lisbon trip');

    expect(await read()).toMatchObject({ name: 'Lisbon trip', members: [{ name: 'Ana' }] });
  });

  it('keeps the name and the new Member when someone joins during a rename', async () => {
    const { rename, join, read } = await setUp();

    const [, joined] = await overlapWritingGroup(
      backend,
      (pausing) => rename('Lisbon trip', pausing),
      () => join(),
    );

    // The join waited for the rename, so it saw the new name.
    expect(joined.group.name).toBe('Lisbon trip');
    expect(await read()).toMatchObject({
      name: 'Lisbon trip',
      members: [{ name: 'Ana' }, { name: 'Ben' }],
    });
  });

  it('keeps the name and the new Member when someone renames during a join', async () => {
    const { rename, join, read } = await setUp();

    const [, renamed] = await overlapWritingGroup(
      backend,
      (pausing) => join(pausing),
      () => rename('Lisbon trip'),
    );

    // The rename waited for the join, so it saw the new Member.
    expect(renamed.members).toMatchObject([{ name: 'Ana' }, { name: 'Ben' }]);
    expect(await read()).toMatchObject({
      name: 'Lisbon trip',
      members: [{ name: 'Ana' }, { name: 'Ben' }],
    });
  });
});
