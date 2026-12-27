import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { LinkChat } from '../../src/groups/application/link-chat.js';
import { RenameGroup } from '../../src/groups/application/rename-group.js';
import { UnlinkChat } from '../../src/groups/application/unlink-chat.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import { matchKey } from '../../src/shared/match-key.js';
import { ChatNotLinked, NotPermitted } from '../../src/shared/refusals.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryGroups,
  InMemoryLinkCodes,
  InMemoryOutbox,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');

/**
 * Unlinking a chat over the fakes. The chat -1001 is linked to "flat". Its Members are Ana, who is
 * the Group owner, Ben, Cem, Dee, who has no identity in the Channel, and Eli, a Placeholder
 * Member. Fay has signed up but is no Member.
 */
async function setUp() {
  const users = new InMemoryUsers();
  const linkCodes = new InMemoryLinkCodes();
  const groups = new InMemoryGroups(linkCodes);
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
  const signUpAs = async (channelUserId: string, firstName: string) => {
    const { userId } = await signUp.execute({
      channel: 'telegram',
      channelUserId,
      username: undefined,
      noticeVersion: 1,
      firstName,
    });
    return userId;
  };
  const ana = await signUpAs('1001', 'Ana');
  const ben = await signUpAs('1002', 'Ben');
  const cem = await signUpAs('1003', 'Cem');
  const fay = await signUpAs('1006', 'Fay');
  const member = (name: string, userId: Id) => ({
    id: `member-${name.toLowerCase()}`,
    userId,
    name,
    nameKey: matchKey(name),
  });
  await groups.add({
    id: 'flat',
    name: 'Flat 3B',
    ownerUserId: ana,
    personalUserId: null,
    inviteCode: 'flat-code',
    chatLinks: [{ channel: 'telegram', chatId: '-1001', title: 'The flat' }],
    members: [
      member('Ana', ana),
      member('Ben', ben),
      member('Cem', cem),
      member('Dee', 'user-dee'),
      { ...member('Eli', ''), userId: null, untrackedMoneyId: 'untracked-eli' },
    ],
  });
  const usersFrontDesk = new UsersFrontDesk(
    users,
    new KeepUsername(users, passThroughUnitOfWork),
    [],
  );
  const notifications = new NotificationsFrontDesk(outbox, clock, random);
  const unlinkChat = new UnlinkChat(groups, usersFrontDesk, notifications, passThroughUnitOfWork);
  const linkChat = new LinkChat(
    groups,
    linkCodes,
    usersFrontDesk,
    notifications,
    passThroughUnitOfWork,
    clock,
  );
  const renameGroup = new RenameGroup(groups, usersFrontDesk, notifications, passThroughUnitOfWork);
  return {
    ana,
    ben,
    cem,
    fay,
    groups,
    linkCodes,
    outbox,
    /** Unlinks a chat for this User, or as a Channel call for `null`. */
    unlink: (userId: Id | null, chatId = '-1001') =>
      unlinkChat.execute({ userId, channel: 'telegram', chatId }),
    /** Links a chat as Ana. */
    link: (linkCode: string, chatId: string) =>
      linkChat.execute({ userId: ana, channel: 'telegram', linkCode, chatId, title: 'Again' }),
    /** Renames "flat" as Ana. */
    rename: (name: string) =>
      renameGroup.execute({ userId: ana, channel: 'telegram', groupId: 'flat', name }),
  };
}

describe('unlinking a chat', () => {
  it('writes one chat_unlinked to the chat that was linked, for a Member who asks', async () => {
    const { ben, groups, outbox, unlink } = await setUp();

    await unlink(ben);

    expect(await groups.findByChat('telegram', '-1001')).toBeUndefined();
    expect(outbox.all()).toEqual([
      {
        id: expect.any(String) as string,
        channel: 'telegram',
        type: 'chat_unlinked',
        recipient: { kind: 'group', groupId: 'flat', externalChatId: '-1001' },
        data: {
          group: { id: 'flat', name: 'Flat 3B' },
          chat_title: 'The flat',
          unlinked_by: { id: 'member-ben', name: 'Ben' },
          reason: null,
        },
        createdAt: NOW,
      },
    ]);
  });

  it('writes one to every User Member the Channel can reach, for a Channel call', async () => {
    const { ana, ben, cem, groups, outbox, unlink } = await setUp();

    await unlink(null);

    expect(await groups.findByChat('telegram', '-1001')).toBeUndefined();
    const written = outbox.all();
    expect(written.map(({ recipient }) => recipient)).toEqual([
      { kind: 'user', userId: ana, externalId: '1001' },
      { kind: 'user', userId: ben, externalId: '1002' },
      { kind: 'user', userId: cem, externalId: '1003' },
    ]);
    for (const notification of written) {
      expect(notification).toMatchObject({ channel: 'telegram', type: 'chat_unlinked' });
      expect(notification.data).toEqual({
        group: { id: 'flat', name: 'Flat 3B' },
        chat_title: 'The flat',
        unlinked_by: null,
        reason: null,
      });
    }
  });

  it('takes only the chat from the Group', async () => {
    const { groups, unlink } = await setUp();
    const before = await groups.findById('flat');

    await unlink(null);

    expect(await groups.findById('flat')).toEqual({ ...before, chatLinks: [] });
  });

  it('refuses a User who is not a Member with NotPermitted, and changes nothing', async () => {
    const { fay, groups, outbox, unlink } = await setUp();

    await expect(unlink(fay)).rejects.toThrow(NotPermitted);

    expect((await groups.findByChat('telegram', '-1001'))?.id).toBe('flat');
    expect(outbox.all()).toEqual([]);
  });

  it('refuses a chat with no link with ChatNotLinked, whoever asks', async () => {
    const { ana, fay, outbox, unlink } = await setUp();

    for (const userId of [ana, fay, null]) {
      await expect(unlink(userId, '-1002')).rejects.toThrow(ChatNotLinked);
    }
    await unlink(null);
    const written = outbox.all().length;
    // The second report of one removal finds no link, so no one is told twice.
    await expect(unlink(null)).rejects.toThrow(ChatNotLinked);
    expect(outbox.all()).toHaveLength(written);
  });

  it("sends the Group's later Notifications to its Members privately", async () => {
    const { ana, ben, cem, outbox, unlink, rename } = await setUp();
    await unlink(ana);

    await rename('Lisbon trip');

    const renamed = outbox.all().filter(({ type }) => type === 'group_renamed');
    // Without Ana, who renames it.
    expect(renamed.map(({ recipient }) => recipient)).toEqual([
      { kind: 'user', userId: ben, externalId: '1002' },
      { kind: 'user', userId: cem, externalId: '1003' },
    ]);
  });

  it('leaves an open Link code of the Group valid, for the same chat too', async () => {
    const { ana, groups, linkCodes, link, unlink } = await setUp();
    await linkCodes.add({
      code: 'open-code',
      groupId: 'flat',
      expiresAt: new Date('2026-12-27T10:00:00.000Z'),
      usedAt: null,
    });

    await unlink(ana);
    await link('open-code', '-1001');

    expect((await groups.findById('flat'))?.chatLinks).toEqual([
      { channel: 'telegram', chatId: '-1001', title: 'Again' },
    ]);
  });
});
