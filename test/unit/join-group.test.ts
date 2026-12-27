import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import type { Group } from '../../src/groups/domain/group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import { matchKey } from '../../src/shared/match-key.js';
import { InviteCodeUnknown } from '../../src/shared/refusals.js';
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

/** Joining a Group over the fakes, for Ben, who has just signed up. */
async function setUp() {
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
  /** Signs up a User with this Telegram user id. */
  const signUpAs = async (channelUserId: string, firstName: string): Promise<Id> => {
    const { userId } = await signUp.execute({
      channel: 'telegram',
      channelUserId,
      username: firstName.toLowerCase(),
      noticeVersion: 1,
      firstName,
    });
    return userId;
  };
  const userId = await signUpAs('1002', 'Ben');
  const joinGroup = new JoinGroup(
    groups,
    new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []),
    new NotificationsFrontDesk(outbox, clock, random),
    passThroughUnitOfWork,
    clock,
    random,
  );
  return {
    ben: userId,
    groups,
    outbox,
    signUpAs,
    join: (request: { inviteCode?: string; firstName?: string; lastInitial?: string | null }) =>
      joinGroup.execute({
        userId,
        channel: 'telegram',
        inviteCode: 'flat-code',
        firstName: 'Ben',
        lastInitial: null,
        ...request,
      }),
  };
}

/** A Group whose Members have these names. The first one is its Group owner. */
function groupOf(
  names: readonly string[],
  { id = 'flat', name = 'Flat 3B' }: { id?: Id; name?: string } = {},
): Group {
  const members = names.map((memberName, index) => ({
    id: `${id}-member-${index}`,
    userId: `${id}-user-${index}`,
    name: memberName,
    nameKey: matchKey(memberName),
  }));
  return {
    id,
    name,
    ownerUserId: `${id}-user-0`,
    personalUserId: null,
    inviteCode: `${id}-code`,
    chatLinks: [],
    members,
  };
}

/** The same Group with this User as one more Member. */
function withMember(group: Group, userId: Id): Group {
  const member = { id: `${group.id}-extra`, userId, name: 'Extra', nameKey: 'extra' };
  return { ...group, members: [...group.members, member] };
}

/** The same Group with a Placeholder Member of this name. */
function withPlaceholderMember(group: Group, name: string): Group {
  const member = {
    id: `${group.id}-placeholder`,
    userId: null,
    untrackedMoneyId: `${group.id}-placeholder-untracked`,
    name,
    nameKey: matchKey(name),
  };
  return { ...group, members: [...group.members, member] };
}

/** This many names that don't match each other. */
function names(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Person ${index}`);
}

describe('joining a Group', () => {
  it('makes the sender a Member', async () => {
    const { join, groups, ben } = await setUp();
    await groups.add(groupOf(['Ana']));

    const joined = await join({ lastInitial: 'N' });

    const id = joined.member.id;
    expect(joined).toEqual({
      group: { id: 'flat', name: 'Flat 3B' },
      member: { id, name: 'Ben' },
      warnings: [],
    });
    const stored = await groups.findById('flat');
    expect(stored?.ownerUserId).toBe('flat-user-0');
    expect(stored?.members).toHaveLength(2);
    expect(stored?.members).toContainEqual({ id, userId: ben, name: 'Ben', nameKey: 'ben' });
  });

  it.each<[string, string[], string, string | null, string]>([
    ['the first name', ['Ana'], 'Ben', 'N', 'Ben'],
    ['the initial when the first name is taken', ['Ben'], 'Ben', 'N', 'Ben N.'],
    ['a number when there is no initial', ['Ben'], 'Ben', null, 'Ben 2'],
    ['a number when the initial is taken too', ['Ben', 'Ben N.'], 'Ben', 'N', 'Ben 2'],
    ['the next number', ['Ben', 'Ben N.', 'Ben 2'], 'Ben', 'N', 'Ben 3'],
    ['the first free number', ['Ben', 'Ben 3'], 'Ben', null, 'Ben 2'],
    ['no name that only looks different', ['BÉN!', 'ben n', 'Ben2'], 'Ben', 'N', 'Ben 3'],
    // "Ben 🏠." has the same match key as "Ben".
    ['no initial that is not a letter', ['Ben'], 'Ben', '🏠', 'Ben 2'],
    ['the name without its leading @', ['Ana'], '@Ben', null, 'Ben'],
    ['the name without any of its leading @', ['Ben'], '@@Ben', 'N', 'Ben N.'],
    ['the first 56 of 57 characters', ['Ana'], 'b'.repeat(57), null, 'b'.repeat(56)],
    [
      'a suffix after the 56 characters',
      ['b'.repeat(56)],
      'b'.repeat(57),
      'N',
      `${'b'.repeat(56)} N.`,
    ],
    ['"Member" for `me`', ['Ana'], 'me', 'N', 'Member'],
    ['"Member" for `@Me!`', ['Ana'], '@Me!', null, 'Member'],
    ['"Member" with no letter or digit', ['Ana'], '🏠🏠', null, 'Member'],
    ['"Member" with the initial', ['Member'], '🏠🏠', 'N', 'Member N.'],
    ['"Member" with a number', ['Member'], '🏠🏠', null, 'Member 2'],
  ])('names the Member with %s', async (_step, taken, firstName, lastInitial, expected) => {
    const { join, groups, ben } = await setUp();
    await groups.add(groupOf(taken));

    const joined = await join({ firstName, lastInitial });

    expect(joined.member.name).toBe(expected);
    const stored = await groups.findById('flat');
    const member = stored?.members.find(({ userId }) => userId === ben);
    expect(member?.name).toBe(expected);
    expect(member?.nameKey).toBe(matchKey(expected));
  });

  it('refuses an unknown code, and the code of an ended Group, with invite_code_unknown', async () => {
    const { join, groups } = await setUp();
    await groups.add(groupOf(['Ana']));

    await expect(join({ inviteCode: 'other-code' })).rejects.toThrow(InviteCodeUnknown);

    groups.end('flat');
    await expect(join({})).rejects.toThrow(InviteCodeUnknown);
  });

  it('refuses a Member of a full Group with already_member, before the limits', async () => {
    const { join, groups, ben } = await setUp();
    // Ben is in 50 Groups too, with the Personal Group and this one.
    await groups.add(withMember(groupOf(names(49)), ben));
    for (let number = 3; number <= 50; number++) {
      await groups.add(withMember(groupOf(['Ana'], { id: `group-${number}` }), ben));
    }

    await expect(join({})).rejects.toMatchObject({ code: 'already_member' });
  });

  it('refuses the 51st Group of the sender with limit_reached, before a full Group', async () => {
    const { join, groups, ben } = await setUp();
    await groups.add(groupOf(names(50)));
    // The Personal Group is the first of the 50.
    for (let number = 2; number <= 50; number++) {
      await groups.add(withMember(groupOf(['Ana'], { id: `group-${number}` }), ben));
    }

    await expect(join({})).rejects.toMatchObject({ code: 'limit_reached', limit: 'user_groups' });
  });

  it('refuses the 51st Member with limit_reached', async () => {
    const { join, groups } = await setUp();
    await groups.add(groupOf(names(49)));
    await groups.add(groupOf(names(50), { id: 'full', name: 'Full' }));

    await expect(join({ inviteCode: 'full-code' })).rejects.toMatchObject({
      code: 'limit_reached',
      limit: 'group_members',
    });
    expect((await groups.findById('full'))?.members).toHaveLength(50);
    await expect(join({})).resolves.toMatchObject({ warnings: [] });
  });

  it('counts a Placeholder Member to the 50 Members', async () => {
    const { join, groups } = await setUp();
    await groups.add(withPlaceholderMember(groupOf(names(49)), 'Dad'));

    await expect(join({})).rejects.toMatchObject({
      code: 'limit_reached',
      limit: 'group_members',
    });
  });

  it("avoids a Placeholder Member's name, and writes no Notification for it", async () => {
    const { join, groups, outbox, signUpAs } = await setUp();
    const ana = await signUpAs('1001', 'Ana');
    await groups.add(withPlaceholderMember(withMember(groupOf(['Owner']), ana), 'Ben'));

    const { member } = await join({ lastInitial: 'N' });

    expect(member.name).toBe('Ben N.');
    expect(outbox.all().map(({ recipient }) => recipient)).toEqual([
      { kind: 'user', userId: ana, externalId: '1001' },
    ]);
  });

  it('warns with same_group_name when another current Group of the sender matches', async () => {
    const { join, groups, ben } = await setUp();
    await groups.add(groupOf(['Ana']));
    await groups.add(withMember(groupOf(['Cem'], { id: 'other', name: 'flat 3b!' }), ben));

    await expect(join({})).resolves.toMatchObject({ warnings: ['same_group_name'] });
  });

  it("doesn't warn about an ended Group, or one the sender is not in", async () => {
    const { join, groups, ben } = await setUp();
    await groups.add(groupOf(['Ana']));
    await groups.add(groupOf(['Cem'], { id: 'not-in' }));
    await groups.add(withMember(groupOf(['Cem'], { id: 'ended' }), ben));
    groups.end('ended');

    await expect(join({})).resolves.toMatchObject({ warnings: [] });
  });

  it('writes one member_joined to each User Member except the one who joins', async () => {
    const { join, groups, outbox, signUpAs } = await setUp();
    const ana = await signUpAs('1001', 'Ana');
    const cem = await signUpAs('1003', 'Cem');
    // Dee has no identity in the Channel, so nothing can reach them there.
    const flat = groupOf(['Dee']);
    await groups.add({
      ...flat,
      members: [
        ...flat.members,
        { id: 'member-ana', userId: ana, name: 'Ana', nameKey: 'ana' },
        { id: 'member-cem', userId: cem, name: 'Cem', nameKey: 'cem' },
      ],
    });

    const { member } = await join({});

    const written = {
      id: expect.any(String) as string,
      channel: 'telegram',
      type: 'member_joined',
      data: { group: { id: 'flat', name: 'Flat 3B' }, member: { id: member.id, name: 'Ben' } },
      createdAt: NOW,
    };
    expect(outbox.all()).toEqual([
      { ...written, recipient: { kind: 'user', userId: ana, externalId: '1001' } },
      { ...written, recipient: { kind: 'user', userId: cem, externalId: '1003' } },
    ]);
    expect(new Set(outbox.all().map(({ id }) => id)).size).toBe(2);
  });

  it('writes one member_joined to the chat of a Group that has one, and none to a Member', async () => {
    const { join, groups, outbox, signUpAs } = await setUp();
    const ana = await signUpAs('1001', 'Ana');
    await groups.add({
      ...withMember(groupOf(['Dee']), ana),
      chatLinks: [{ channel: 'telegram', chatId: '-1001', title: 'The flat' }],
    });

    await join({});

    expect(outbox.all()).toMatchObject([
      {
        type: 'member_joined',
        recipient: { kind: 'group', groupId: 'flat', externalChatId: '-1001' },
      },
    ]);
  });

  it('writes no Notification when the join is refused', async () => {
    const { join, groups, outbox, signUpAs } = await setUp();
    const ana = await signUpAs('1001', 'Ana');
    await groups.add(withMember(groupOf(names(49)), ana));

    await expect(join({})).rejects.toMatchObject({ code: 'limit_reached' });

    expect(outbox.all()).toEqual([]);
  });
});
