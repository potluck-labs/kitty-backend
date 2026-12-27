import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { inviteCodeOf } from '../../src/groups/domain/group.js';
import type { Id } from '../../src/shared/ids.js';
import { GetDirectory } from '../../src/users/application/get-directory.js';
import { ListAccounts } from '../../src/users/application/list-accounts.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { addPlaceholderMember, newGroupIn } from '../support/groups.js';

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

  it('are loaded with their Group, beside its User Members', async () => {
    const { userId, groupId } = await newGroupIn(backend);

    const dad = await addPlaceholderMember(backend, { groupId });

    const group = await groupWith(groupId);
    expect(group?.members).toEqual([
      { id: expect.any(String) as string, userId, name: 'Ana', nameKey: 'ana' },
      {
        id: dad.id,
        userId: null,
        untrackedMoneyId: dad.untrackedMoneyId,
        name: 'Dad',
        nameKey: 'dad',
      },
    ]);
  });

  it('have Untracked money that never opened', async () => {
    const { groupId } = await newGroupIn(backend);

    const dad = await addPlaceholderMember(backend, { groupId });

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
    const { userId, groupId } = await newGroupIn(backend);
    const dad = await addPlaceholderMember(backend, { groupId });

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
    const { groupId } = await newGroupIn(backend);
    const dad = await addPlaceholderMember(backend, { groupId, name: 'Ben' });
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
});
