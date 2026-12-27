import { describe, expect, it } from 'vitest';
import { MigrateChat } from '../../src/groups/application/migrate-chat.js';
import { ChatAlreadyLinked, newGroup, newPersonalGroup } from '../../src/groups/domain/group.js';
import {
  NotificationsFrontDesk,
  type Recipient,
} from '../../src/notifications/application/front-desk.js';
import { ChatNotLinked } from '../../src/shared/refusals.js';
import {
  countingRandom,
  fixedClock,
  InMemoryGroups,
  InMemoryOutbox,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');
const LATER = new Date('2026-12-27T09:05:00.000Z');

/**
 * Moving a chat over the fakes. Ana made "flat", linked to the chat -1001, "trip", linked to
 * -1002, and "house", which has no chat.
 */
async function setUp() {
  const groups = new InMemoryGroups();
  const outbox = new InMemoryOutbox();
  const personal = newPersonalGroup({
    ids: { group: 'ana-personal', member: 'ana-in-personal' },
    userId: 'ana',
    firstName: 'Ana',
  });
  await groups.add(personal);
  const add = (id: string, chatId: string | null) =>
    groups.add(
      newGroup({
        ids: { group: id, member: `ana-in-${id}` },
        inviteCode: `${id}-invite-code`,
        chatLink: chatId === null ? null : { channel: 'telegram', chatId, title: `Title ${id}` },
        name: `The ${id}`,
        userId: 'ana',
        currentGroups: [personal],
      }),
    );
  await add('flat', '-1001');
  await add('trip', '-1002');
  await add('house', null);
  const frontDesk = new NotificationsFrontDesk(outbox, fixedClock(NOW), countingRandom());
  const migrateChat = new MigrateChat(groups, frontDesk, passThroughUnitOfWork);
  return {
    groups,
    outbox,
    move: (chatId: string, newChatId: string) =>
      migrateChat.execute({ channel: 'telegram', chatId, newChatId }),
    /** Writes one Notification to this recipient, and returns its id. */
    write: async (recipient: Recipient) => {
      await frontDesk.write({
        channel: 'telegram',
        recipients: [recipient],
        content: {
          type: 'member_joined',
          data: { group: { id: 'flat', name: 'The flat' }, member: { id: 'ben', name: 'Ben' } },
        },
      });
      const id = outbox.all().at(-1)?.id;
      if (id === undefined) throw new Error('No Notification was written.');
      return id;
    },
    recipients: () => outbox.all().map(({ recipient }) => recipient),
  };
}

function toChat(externalChatId: string, groupId = 'flat'): Recipient {
  return { kind: 'group', groupId, externalChatId };
}

describe('moving a chat', () => {
  it('gives the link the new chat id, and keeps the Group and the title', async () => {
    const { groups, outbox, move } = await setUp();
    const before = await groups.findById('flat');

    const moved = await move('-1001', '-1009');

    expect(moved).toEqual({ id: 'flat', name: 'The flat' });
    expect(await groups.findByChat('telegram', '-1001')).toBeUndefined();
    expect(await groups.findByChat('telegram', '-1009')).toEqual({
      ...before,
      chatLinks: [{ channel: 'telegram', chatId: '-1009', title: 'Title flat' }],
    });
    expect(outbox.all()).toEqual([]);
  });

  it('moves every Notification to the chat that is not acked, also a leased one', async () => {
    const { outbox, move, write, recipients } = await setUp();
    const acked = await write(toChat('-1001'));
    await outbox.ack({ channel: 'telegram', results: new Map([[acked, 'delivered']]), now: NOW });
    await write(toChat('-1001'));
    await outbox.lease({ channel: 'telegram', limit: 50, now: NOW, leasedUntil: LATER });
    await write(toChat('-1001'));

    await move('-1001', '-1009');

    expect(recipients()).toEqual([toChat('-1001'), toChat('-1009'), toChat('-1009')]);
    // The lease stays, so a pull gets only the last one until it runs out.
    const pull = (now: Date) =>
      outbox.lease({ channel: 'telegram', limit: 50, now, leasedUntil: LATER });
    expect(await pull(NOW)).toHaveLength(1);
    expect(await pull(LATER)).toHaveLength(2);
  });

  it('leaves a Notification to another chat, or to a User with the same id, as it is', async () => {
    const { move, write, recipients } = await setUp();
    const user: Recipient = { kind: 'user', userId: 'ana', externalId: '-1001' };
    await write(toChat('-1002', 'trip'));
    await write(user);

    await move('-1001', '-1009');

    expect(recipients()).toEqual([toChat('-1002', 'trip'), user]);
  });

  it('refuses a chat with no link, also when the same move is reported again', async () => {
    const { groups, move } = await setUp();
    await move('-1001', '-1009');

    await expect(move('-1001', '-1009')).rejects.toBeInstanceOf(ChatNotLinked);
    await expect(move('-3000', '-3001')).rejects.toBeInstanceOf(ChatNotLinked);
    expect((await groups.findByChat('telegram', '-1009'))?.id).toBe('flat');
  });

  it('refuses the chat of an ended Group', async () => {
    const { groups, move } = await setUp();
    groups.end('flat');

    await expect(move('-1001', '-1009')).rejects.toBeInstanceOf(ChatNotLinked);
  });

  it('changes nothing when the new id is the old one', async () => {
    const { groups, move, write, recipients } = await setUp();
    await write(toChat('-1001'));

    expect(await move('-1001', '-1001')).toEqual({ id: 'flat', name: 'The flat' });
    expect((await groups.findByChat('telegram', '-1001'))?.id).toBe('flat');
    expect(recipients()).toEqual([toChat('-1001')]);
  });

  it.each(['active', 'ended'])(
    'fails, and changes nothing, when an %s Group has the new id',
    async (state) => {
      const { groups, move, write, recipients } = await setUp();
      await write(toChat('-1001'));
      if (state === 'ended') groups.end('trip');

      const failure = await move('-1001', '-1002').catch((error: unknown) => error);

      // The contract has no refusal for this, so it is a bug and not a `409`.
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(ChatAlreadyLinked);
      expect((await groups.findByChat('telegram', '-1001'))?.id).toBe('flat');
      expect(recipients()).toEqual([toChat('-1001')]);
    },
  );
});
