import { describe, expect, it } from 'vitest';
import { CreateChatLinkCode } from '../../src/groups/application/create-chat-link-code.js';
import { LinkChat } from '../../src/groups/application/link-chat.js';
import {
  ChatAlreadyLinked,
  type ChatLink,
  newGroup,
  newPersonalGroup,
} from '../../src/groups/domain/group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { matchKey } from '../../src/shared/match-key.js';
import { LinkCodeUnknown, NotPermitted } from '../../src/shared/refusals.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import {
  countingRandom,
  InMemoryGroups,
  InMemoryLinkCodes,
  InMemoryOutbox,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');

/**
 * Linking a chat over the fakes. Ana made "flat" and "trip", which have no chat, and "linked",
 * which has the chat -1009. Ben is a Member of "flat" only.
 */
async function setUp() {
  let now = NOW;
  const clock = { now: () => now };
  const random = countingRandom();
  const users = new InMemoryUsers();
  const linkCodes = new InMemoryLinkCodes();
  const groups = new InMemoryGroups(linkCodes);
  const outbox = new InMemoryOutbox();
  const personal = newPersonalGroup({
    ids: { group: 'ana-personal', member: 'ana-in-personal' },
    userId: 'ana',
    firstName: 'Ana',
  });
  await groups.add(personal);
  const madeByAna = (id: string, chatLink: ChatLink | null) =>
    newGroup({
      ids: { group: id, member: `ana-in-${id}` },
      inviteCode: `${id}-invite-code`,
      chatLink,
      name: `The ${id}`,
      userId: 'ana',
      currentGroups: [personal],
    });
  const flat = madeByAna('flat', null);
  const ben = { id: 'ben-in-flat', userId: 'ben', name: 'Ben', nameKey: matchKey('Ben') };
  await groups.add({ ...flat, members: [...flat.members, ben] });
  await groups.add(madeByAna('trip', null));
  await groups.add(madeByAna('linked', { channel: 'telegram', chatId: '-1009', title: 'Old' }));
  const createChatLinkCode = new CreateChatLinkCode(
    groups,
    linkCodes,
    passThroughUnitOfWork,
    clock,
    random,
  );
  const linkChat = new LinkChat(
    groups,
    linkCodes,
    new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []),
    new NotificationsFrontDesk(outbox, clock, random),
    passThroughUnitOfWork,
    clock,
  );
  return {
    groups,
    linkCodes,
    outbox,
    /** Issues a Link code as Ana. */
    issue: async (groupId = 'flat') =>
      (await createChatLinkCode.execute({ userId: 'ana', channel: 'telegram', groupId })).code,
    /** Links the chat -1001 as Ben, unless the request says otherwise. */
    link: (linkCode: string, request: { userId?: string; chatId?: string; title?: string } = {}) =>
      linkChat.execute({
        userId: 'ben',
        channel: 'telegram',
        linkCode,
        chatId: '-1001',
        title: 'Flat 3B',
        ...request,
      }),
    setTime: (time: string) => (now = new Date(time)),
  };
}

describe('linking a chat', () => {
  it('links the chat to the Group of the code, for a Member who is not its Group owner', async () => {
    const { groups, issue, link } = await setUp();
    const title = 'The flat on the third floor '.repeat(5);

    const linked = await link(await issue(), { title });

    expect(linked).toEqual({ id: 'flat', name: 'The flat' });
    expect((await groups.findByChat('telegram', '-1001'))?.id).toBe('flat');
    expect((await groups.findById('flat'))?.chatLinks).toEqual([
      { channel: 'telegram', chatId: '-1001', title },
    ]);
  });

  it('writes one chat_linked to the newly linked chat, and none to a Member', async () => {
    const { outbox, issue, link } = await setUp();

    await link(await issue());

    expect(outbox.all()).toEqual([
      {
        id: expect.any(String) as string,
        channel: 'telegram',
        type: 'chat_linked',
        recipient: { kind: 'group', groupId: 'flat', externalChatId: '-1001' },
        data: {
          group: { id: 'flat', name: 'The flat' },
          chat_title: 'Flat 3B',
          linked_by: { id: 'ben-in-flat', name: 'Ben' },
        },
        createdAt: NOW,
      },
    ]);
  });

  it('refuses a code that never was one, and the Invite code of a Group', async () => {
    const { link } = await setUp();

    for (const code of ['other-code', 'flat-invite-code']) {
      await expect(link(code)).rejects.toThrow(LinkCodeUnknown);
    }
  });

  it('refuses a code that a newer one cancelled, but takes the newer one', async () => {
    const { issue, link } = await setUp();
    const older = await issue();
    const newer = await issue();

    await expect(link(older)).rejects.toThrow(LinkCodeUnknown);
    await expect(link(newer)).resolves.toMatchObject({ id: 'flat' });
  });

  it('refuses the code of an ended Group, also when it was used or has expired', async () => {
    const { groups, issue, link, setTime } = await setUp();
    const [used, expired] = [await issue('flat'), await issue('trip')];
    await link(used);
    groups.end('flat');
    groups.end('trip');
    setTime('2026-12-27T10:00:01.000Z');

    for (const code of [used, expired]) {
      await expect(link(code)).rejects.toThrow(LinkCodeUnknown);
    }
  });

  it('refuses a used code with link_code_used, also after it has expired', async () => {
    const { groups, issue, link, setTime } = await setUp();
    const code = await issue();
    await link(code);

    await expect(link(code, { chatId: '-1002' })).rejects.toMatchObject({ code: 'link_code_used' });
    setTime('2026-12-27T10:00:01.000Z');
    // Eve isn't a Member, which comes after the code.
    await expect(link(code, { userId: 'eve' })).rejects.toMatchObject({ code: 'link_code_used' });
    expect((await groups.findById('flat'))?.chatLinks).toMatchObject([{ chatId: '-1001' }]);
  });

  it('takes a code one second before 1 hour has passed', async () => {
    const { issue, link, setTime } = await setUp();
    const code = await issue();

    setTime('2026-12-27T09:59:59.000Z');

    await expect(link(code)).resolves.toMatchObject({ id: 'flat' });
  });

  it.each(['2026-12-27T10:00:00.000Z', '2026-12-27T10:00:01.000Z'])(
    'refuses a code of 09:00 with link_code_expired at %s, whoever sends it',
    async (time) => {
      const { groups, issue, link, setTime } = await setUp();
      const code = await issue();

      setTime(time);

      for (const userId of ['ben', 'eve']) {
        await expect(link(code, { userId })).rejects.toMatchObject({ code: 'link_code_expired' });
      }
      expect((await groups.findById('flat'))?.chatLinks).toEqual([]);
    },
  );

  it('refuses a User who is not a Member with NotPermitted, before the chat', async () => {
    const { issue, link } = await setUp();
    // Ben is a Member of another Group of Ana's, but not of this one.
    const code = await issue('trip');

    for (const chatId of ['-1001', '-1009']) {
      await expect(link(code, { chatId })).rejects.toThrow(NotPermitted);
    }
  });

  it('refuses a chat of another Group with chat_already_linked, also when that one ended', async () => {
    const { groups, issue, link } = await setUp();
    const code = await issue();

    await expect(link(code, { chatId: '-1009' })).rejects.toMatchObject({
      code: 'chat_already_linked',
    });
    groups.end('linked');
    await expect(link(code, { chatId: '-1009' })).rejects.toMatchObject({
      code: 'chat_already_linked',
    });
  });

  it('refuses a Group that got a chat after the code was issued, but the chat comes first', async () => {
    const { groups, issue, link } = await setUp();
    const code = await issue();
    const flat = await groups.findById('flat');
    if (flat === undefined) throw new Error('The Group is there.');
    await groups.save({
      ...flat,
      chatLinks: [{ channel: 'telegram', chatId: '-1005', title: 'Other' }],
    });

    await expect(link(code)).rejects.toMatchObject({ code: 'group_already_linked' });
    for (const chatId of ['-1005', '-1009']) {
      await expect(link(code, { chatId })).rejects.toMatchObject({ code: 'chat_already_linked' });
    }
  });

  it('fails for a Personal Group, which never gets a Link code', async () => {
    const { groups, linkCodes, link } = await setUp();
    await linkCodes.add({
      code: 'impossible-code',
      groupId: 'ana-personal',
      expiresAt: new Date('2026-12-27T10:00:00.000Z'),
      usedAt: null,
    });

    await expect(link('impossible-code', { userId: 'ana' })).rejects.toThrow(
      new Error('A Personal Group never has a chat.'),
    );
    expect((await groups.findById('ana-personal'))?.chatLinks).toEqual([]);
  });

  it('leaves the code valid and writes no Notification when an attempt is refused', async () => {
    const { outbox, issue, link } = await setUp();
    const code = await issue();

    await expect(link(code, { userId: 'eve' })).rejects.toThrow(NotPermitted);
    await expect(link(code, { chatId: '-1009' })).rejects.toThrow(ChatAlreadyLinked);
    expect(outbox.all()).toEqual([]);

    await expect(link(code)).resolves.toMatchObject({ id: 'flat' });
  });
});
