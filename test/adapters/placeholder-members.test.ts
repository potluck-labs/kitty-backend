import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { AddPlaceholderMember } from '../../src/groups/application/add-placeholder-member.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { inviteCodeOf, type PlaceholderMember } from '../../src/groups/domain/group.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { GetDirectory } from '../../src/users/application/get-directory.js';
import { ListAccounts } from '../../src/users/application/list-accounts.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { type MadeGroup, newGroupIn } from '../support/groups.js';
import { overlapWritingGroup } from '../support/overlap.js';

describe('Placeholder Members against Postgres', () => {
  let backend: Backend;
  let database: Kysely<Database>;

  beforeAll(async () => {
    backend = await startBackend();
    database = backend.get(DATABASE);
  });

  afterAll(async () => {
    await backend.stop();
  });

  function groupWith(groupId: Id) {
    return backend.get<GroupRepository>(GROUP_REPOSITORY).findById(groupId);
  }

  /** Adds a Placeholder Member as the maker, on this repository when one is given. */
  function add(
    { userId, groupId }: MadeGroup,
    name: string,
    groups = backend.get<GroupRepository>(GROUP_REPOSITORY),
  ) {
    return new AddPlaceholderMember(
      groups,
      backend.get(UsersFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    ).execute({ userId, groupId, name });
  }

  /** Adds a Placeholder Member as the maker, and loads them. */
  async function addAndLoad(made: MadeGroup, name = 'Dad'): Promise<PlaceholderMember> {
    const { id } = await add(made, name);
    const member = (await groupWith(made.groupId))?.members.find((other) => other.id === id);
    if (member?.userId !== null) throw new Error('The Group has no such Placeholder Member.');
    return member;
  }

  it('are loaded with their Group, beside its User Members', async () => {
    const made = await newGroupIn(backend);
    const { userId, groupId } = made;

    const dad = await addAndLoad(made);

    const group = await groupWith(groupId);
    expect(group?.members).toEqual([
      { id: expect.any(String) as string, userId, name: 'Ana', nameKey: 'ana' },
      {
        id: dad.id,
        userId: null,
        untrackedMoneyId: expect.any(String) as string,
        name: 'Dad',
        nameKey: 'dad',
      },
    ]);
  });

  it('have Untracked money that never opened', async () => {
    const dad = await addAndLoad(await newGroupIn(backend));

    // No use case reads it yet, so the test reads the row.
    const accounts = await database
      .selectFrom('accounts')
      .select(['id', 'user_id', 'name', 'name_key', 'opened_at', 'closed_at', 'deleted_at'])
      .where('placeholder_member_id', '=', dad.id)
      .execute();
    expect(accounts).toEqual([
      {
        id: dad.untrackedMoneyId,
        user_id: null,
        name: 'Untracked',
        name_key: 'untracked',
        opened_at: null,
        closed_at: null,
        deleted_at: null,
      },
    ]);
  });

  it("never have their Untracked money in a User's Accounts", async () => {
    const made = await newGroupIn(backend);
    const { userId, groupId } = made;
    const dad = await addAndLoad(made);

    const listed = await backend.get(ListAccounts).execute({ userId, includeClosed: true });
    const directory = await backend.get(GetDirectory).execute({ userId, channel: 'telegram' });

    for (const accounts of [listed, directory.accounts]) {
      expect(accounts).toHaveLength(1);
      expect(accounts[0]?.id).not.toBe(dad.untrackedMoneyId);
    }
    expect(directory.groups.find(({ id }) => id === groupId)?.members).toMatchObject([
      { name: 'Ana', isMe: true, isPlaceholder: false },
      { id: dad.id, name: 'Dad', username: null, isMe: false, isPlaceholder: true },
    ]);
  });

  it('keep their name when a User with the same first name joins', async () => {
    const made = await newGroupIn(backend);
    const { groupId } = made;
    const dad = await addAndLoad(made, 'Ben');
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: newActor(),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ben',
    });
    const group = await groupWith(groupId);
    if (group === undefined) throw new Error('There is no such Group.');

    const { member } = await backend.get(JoinGroup).execute({
      userId,
      channel: 'telegram',
      inviteCode: inviteCodeOf(group),
      firstName: 'Ben',
      lastInitial: 'N',
    });

    expect(member.name).toBe('Ben N.');
    expect((await groupWith(groupId))?.members).toContainEqual(dad);
  });

  it('refuse a second one with a matching name when both are added at once', async () => {
    const made = await newGroupIn(backend);

    const [first, second] = await overlapWritingGroup(
      backend,
      (pausing) => add(made, 'Dad', pausing),
      () => add(made, 'dad').catch((error: unknown) => error),
    );

    // The second waited for the first, so it saw the name.
    expect(second).toMatchObject({ code: 'name_taken' });
    expect((await groupWith(made.groupId))?.members).toMatchObject([
      { name: 'Ana' },
      { id: first.id, name: 'Dad' },
    ]);
  });

  it('are not in the Group when their Untracked money fails to save', async () => {
    const made = await newGroupIn(backend);
    const usersThatFail = {
      addPlaceholderUntrackedMoney: () => Promise.reject(new Error('It failed.')),
    } as unknown as UsersFrontDesk;
    const failing = new AddPlaceholderMember(
      backend.get<GroupRepository>(GROUP_REPOSITORY),
      usersThatFail,
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    );

    await expect(failing.execute({ ...made, name: 'Dad' })).rejects.toThrow('It failed.');

    expect((await groupWith(made.groupId))?.members).toMatchObject([{ name: 'Ana' }]);
  });
});
