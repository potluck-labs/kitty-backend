import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { RenameGroup } from '../../src/groups/application/rename-group.js';
import type { ChatLink } from '../../src/groups/domain/group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import { matchKey } from '../../src/shared/match-key.js';
import { NotFound, ValidationFailed } from '../../src/shared/refusals.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryGroups,
  InMemoryOutbox,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');

const CHAT: ChatLink = { channel: 'telegram', chatId: '-1001', title: 'The flat' };

/**
 * Renaming a Group over the fakes. Ana, Ben, Cem, and Dee are the Members of "flat 3b". Dee has no
 * identity in the Channel, so nothing can reach them there. The Group has no chat, unless the test
 * gives it one.
 */
async function setUp({ chatLinks = [] }: { chatLinks?: ChatLink[] } = {}) {
  const users = new InMemoryUsers();
  const groups = new InMemoryGroups();
  const outbox = new InMemoryOutbox();
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const signUp = new SignUp(
    users,
    new GroupsFrontDesk(groups, clock, random),
    fakeLedger({ clock, random }),
    passThroughUnitOfWork,
    [{ version: 1, markdown: 'Version 1' }],
    clock,
    random,
  );
  const signUpAs = (channelUserId: string, firstName: string) =>
    signUp.execute({
      channel: 'telegram',
      channelUserId,
      username: firstName.toLowerCase(),
      noticeVersion: 1,
      firstName,
    });
  const ana = await signUpAs('1001', 'Ana');
  const ben = await signUpAs('1002', 'Ben');
  const cem = await signUpAs('1003', 'Cem');
  const member = (name: string, userId: Id) => ({
    id: `member-${name.toLowerCase()}`,
    userId,
    name,
    nameKey: matchKey(name),
  });
  await groups.add({
    id: 'flat',
    name: 'flat 3b',
    ownerUserId: ana.userId,
    personalUserId: null,
    inviteCode: 'flat-code',
    chatLinks,
    members: [
      member('Ana', ana.userId),
      member('Ben', ben.userId),
      member('Cem', cem.userId),
      member('Dee', 'user-dee'),
    ],
  });
  const renameGroup = new RenameGroup(
    groups,
    new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []),
    new NotificationsFrontDesk(outbox, clock, random),
    passThroughUnitOfWork,
  );
  return {
    ana: ana.userId,
    ben: ben.userId,
    cem: cem.userId,
    personalGroupOfBen: ben.personalGroup.id,
    groups,
    outbox,
    /** Renames the Group as Ben, who isn't its Group owner. */
    rename: (name: string, request: { userId?: Id; groupId?: Id } = {}) =>
      renameGroup.execute({
        userId: ben.userId,
        channel: 'telegram',
        groupId: 'flat',
        name,
        ...request,
      }),
  };
}

describe('renaming a Group', () => {
  it('gives the Group its new name, for a Member who is not its Group owner', async () => {
    const { rename, groups } = await setUp({ chatLinks: [CHAT] });

    const renamed = await rename('Lisbon trip');

    expect(renamed).toMatchObject({
      id: 'flat',
      name: 'Lisbon trip',
      isPersonal: false,
      ownerMemberId: 'member-ana',
      chat: { chatId: '-1001', title: 'The flat' },
    });
    expect(renamed.members.map(({ name }) => name)).toEqual(['Ana', 'Ben', 'Cem', 'Dee']);
    expect((await groups.findById('flat'))?.name).toBe('Lisbon trip');
  });

  it.each([
    ['name_reserved', 'Personal'],
    ['name_reserved', ' PERSÓNAL! '],
    ['name_invalid', '🏠🏠'],
    ['name_invalid', ''],
    ['name_invalid', 'b'.repeat(65)],
  ])('refuses a name with %s: "%s"', async (code, name) => {
    const { rename, groups } = await setUp();

    await expect(rename(name)).rejects.toMatchObject({ errors: [{ field: 'name', code }] });

    expect((await groups.findById('flat'))?.name).toBe('flat 3b');
  });

  it('takes a name of 64 characters', async () => {
    const { rename } = await setUp();

    await expect(rename('b'.repeat(64))).resolves.toMatchObject({ name: 'b'.repeat(64) });
  });

  it.each(['Pocket money', 'Personal', '🏠🏠', 'b'.repeat(65)])(
    'refuses a Personal Group with personal_group_restricted, whatever the name: "%s"',
    async (name) => {
      const { rename, groups, personalGroupOfBen: groupId } = await setUp();

      await expect(rename(name, { groupId })).rejects.toMatchObject({
        code: 'personal_group_restricted',
      });

      expect((await groups.findById(groupId))?.name).toBe('Personal');
    },
  );

  it('refuses someone who is not a Member, an unknown Group, and an ended one, before the name', async () => {
    const { rename, groups, personalGroupOfBen, ana } = await setUp();

    for (const name of ['Lisbon trip', 'Personal']) {
      await expect(rename(name, { userId: 'user-eve' })).rejects.toThrow(NotFound);
      await expect(rename(name, { groupId: 'other' })).rejects.toThrow(NotFound);
      await expect(rename(name, { userId: ana, groupId: personalGroupOfBen })).rejects.toThrow(
        NotFound,
      );
    }
    groups.end('flat');
    await expect(rename('Lisbon trip')).rejects.toThrow(NotFound);
  });

  it('writes one group_renamed to each User Member except the one who renames', async () => {
    const { rename, outbox, ana, cem } = await setUp();

    await rename('Lisbon trip');

    const written = {
      id: expect.any(String) as string,
      channel: 'telegram',
      type: 'group_renamed',
      data: {
        group: { id: 'flat', name: 'Lisbon trip' },
        old_name: 'flat 3b',
        new_name: 'Lisbon trip',
        renamed_by: { id: 'member-ben', name: 'Ben' },
      },
      createdAt: NOW,
    };
    expect(outbox.all()).toEqual([
      { ...written, recipient: { kind: 'user', userId: ana, externalId: '1001' } },
      { ...written, recipient: { kind: 'user', userId: cem, externalId: '1003' } },
    ]);
  });

  it('writes one group_renamed to the chat of a Group that has one, and none to a Member', async () => {
    const { rename, outbox } = await setUp({ chatLinks: [CHAT] });

    await rename('Lisbon trip');

    expect(outbox.all()).toMatchObject([
      {
        type: 'group_renamed',
        recipient: { kind: 'group', groupId: 'flat', externalChatId: '-1001' },
      },
    ]);
  });

  it('writes no Notification when the rename is refused', async () => {
    const { rename, outbox } = await setUp();

    await expect(rename('Personal')).rejects.toThrow(ValidationFailed);

    expect(outbox.all()).toEqual([]);
  });

  it('changes nothing and writes nothing when the Group has exactly that name', async () => {
    const { rename, groups, outbox } = await setUp();

    await expect(rename('flat 3b')).resolves.toMatchObject({ id: 'flat', name: 'flat 3b' });

    expect((await groups.findById('flat'))?.name).toBe('flat 3b');
    expect(outbox.all()).toEqual([]);
  });

  it('counts a change of case only as a rename', async () => {
    const { rename, groups, outbox } = await setUp();

    await expect(rename('Flat 3B')).resolves.toMatchObject({ name: 'Flat 3B' });

    expect((await groups.findById('flat'))?.name).toBe('Flat 3B');
    expect(outbox.all().map(({ data }) => data)).toMatchObject([
      { old_name: 'flat 3b', new_name: 'Flat 3B' },
      { old_name: 'flat 3b', new_name: 'Flat 3B' },
    ]);
  });
});
