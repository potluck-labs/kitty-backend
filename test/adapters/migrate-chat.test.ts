import type { Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { MigrateChat } from '../../src/groups/application/migrate-chat.js';
import { AckNotifications } from '../../src/notifications/application/ack-notifications.js';
import {
  NotificationsFrontDesk,
  type Recipient,
} from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { ChatNotLinked } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlapAtPause, overlapWritingGroup } from '../support/overlap.js';

/** Moving a chat with the real database adapters, logged in as `kitty_app`. */
describe('moving a chat against Postgres', () => {
  let backend: Backend;
  let groups: GroupRepository;
  let nextChat = 1001;

  beforeAll(async () => {
    backend = await startBackend();
    groups = backend.get(GROUP_REPOSITORY);
  });

  // Each test starts with every earlier Notification under a lease.
  beforeEach(async () => {
    while ((await lease()).length > 0);
  });

  afterAll(async () => {
    await backend.stop();
  });

  function lease() {
    return backend.get(LeaseNotifications).execute({ channel: 'telegram', limit: 50 });
  }

  function ack(id: Id) {
    return backend
      .get(AckNotifications)
      .execute({ channel: 'telegram', acks: [{ id, result: 'delivered' }] });
  }

  function newChatId(): string {
    return `-${nextChat++}`;
  }

  async function signUp(): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: newActor(),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    return userId;
  }

  /** A Group that a new User made from a chat, and the new id that the chat gets. */
  async function newGroup() {
    const userId = await signUp();
    const [chatId, movedChatId] = [newChatId(), newChatId()];
    const { id: groupId } = await backend.get(CreateGroup).execute({
      userId,
      channel: 'telegram',
      chat: { chatId, title: 'The flat' },
    });
    const inviteCode = await backend.get(GetInviteCode).execute({ userId, groupId });
    /** Moves the chat, on this repository when one is given. */
    const move = (repository = groups, to = movedChatId) =>
      new MigrateChat(
        repository,
        backend.get(NotificationsFrontDesk),
        backend.get<UnitOfWork>(UNIT_OF_WORK),
      ).execute({ channel: 'telegram', chatId, newChatId: to });
    /** A new User joins, which writes one Notification to the chat. */
    const join = async (repository = groups) => {
      const joiner = await signUp();
      return new JoinGroup(
        repository,
        backend.get(UsersFrontDesk),
        backend.get(NotificationsFrontDesk),
        backend.get<UnitOfWork>(UNIT_OF_WORK),
        systemClock,
        systemRandom,
      ).execute({
        userId: joiner,
        channel: 'telegram',
        inviteCode,
        firstName: 'Ben',
        lastInitial: null,
      });
    };
    const toChat = (externalChatId: string): Recipient => ({
      kind: 'group',
      groupId,
      externalChatId,
    });
    return { userId, groupId, chatId, movedChatId, move, join, toChat };
  }

  /** The recipients of the Notifications about this Group, the oldest first, also of acked ones. */
  async function storedChatIds(groupId: Id) {
    const rows = await backend
      .get<Kysely<Database>>(DATABASE)
      .selectFrom('notifications')
      .select(['recipient_external_id', 'acked_at'])
      .where('recipient_group_id', '=', groupId)
      .orderBy('id')
      .execute();
    return rows.map((row) => ({ chatId: row.recipient_external_id, acked: row.acked_at !== null }));
  }

  /** What the work was refused with. */
  function refusalOf(work: Promise<unknown>): Promise<unknown> {
    return work.then(
      () => 'It was not refused.',
      (error: unknown) => error,
    );
  }

  it('stores the new chat id, and keeps the Group and the title', async () => {
    const { groupId, chatId, movedChatId, move } = await newGroup();
    const before = await groups.findById(groupId);

    await expect(move()).resolves.toEqual({ id: groupId, name: 'The flat' });

    expect(await groups.findByChat('telegram', chatId)).toBeUndefined();
    expect(await groups.findByChat('telegram', movedChatId)).toEqual({
      ...before,
      chatLinks: [{ channel: 'telegram', chatId: movedChatId, title: 'The flat' }],
    });
  });

  it('moves the pending and the leased Notifications to the chat, and no others', async () => {
    const { userId, groupId, chatId, movedChatId, move, join, toChat } = await newGroup();
    await join();
    const [acked] = await lease();
    if (acked === undefined) throw new Error('The join wrote no Notification.');
    await ack(acked.id);
    await join();
    await lease();
    await join();
    const other = await newGroup();
    await other.join();
    // A Telegram user id is never a chat id of a group, but nothing in the outbox says so.
    const user: Recipient = { kind: 'user', userId, externalId: chatId };
    await backend.get(NotificationsFrontDesk).write({
      channel: 'telegram',
      recipients: [user],
      content: {
        type: 'member_joined',
        data: { group: { id: groupId, name: 'Flat' }, member: { id: userId, name: 'Ben' } },
      },
    });

    await move();

    expect(await storedChatIds(groupId)).toEqual([
      { chatId, acked: true },
      { chatId: movedChatId, acked: false },
      { chatId: movedChatId, acked: false },
    ]);
    // Without the leased one, whose lease stays.
    expect((await lease()).map(({ recipient }) => recipient)).toEqual([
      toChat(movedChatId),
      other.toChat(other.chatId),
      user,
    ]);
  });

  it('changes nothing when the new id is the old one', async () => {
    const { groupId, chatId, move, join } = await newGroup();
    await join();

    await expect(move(groups, chatId)).resolves.toMatchObject({ id: groupId });

    expect(await groups.findByChat('telegram', chatId)).toMatchObject({ id: groupId });
    expect(await storedChatIds(groupId)).toEqual([{ chatId, acked: false }]);
  });

  it('sends what a join during the move writes to the new chat id', async () => {
    const { groupId, movedChatId, move, join } = await newGroup();

    await overlapWritingGroup(
      backend,
      (pausing) => move(pausing),
      () => join(),
    );

    expect(await storedChatIds(groupId)).toEqual([{ chatId: movedChatId, acked: false }]);
    expect((await groups.findByChat('telegram', movedChatId))?.members).toHaveLength(2);
  });

  it('moves what a join writes when the move arrives during it', async () => {
    const { groupId, movedChatId, move, join } = await newGroup();

    await overlapWritingGroup(
      backend,
      (pausing) => join(pausing),
      () => move(),
    );

    expect(await storedChatIds(groupId)).toEqual([{ chatId: movedChatId, acked: false }]);
    expect((await groups.findByChat('telegram', movedChatId))?.members).toHaveLength(2);
  });

  it('refuses the second of two reports of one move at once', async () => {
    const { groupId, movedChatId, move } = await newGroup();

    const [moved, refusal] = await overlapWritingGroup(
      backend,
      (pausing) => move(pausing),
      () => refusalOf(move()),
    );

    expect(moved).toMatchObject({ id: groupId });
    expect(refusal).toBeInstanceOf(ChatNotLinked);
    expect(await groups.findByChat('telegram', movedChatId)).toMatchObject({ id: groupId });
  });

  it('keeps an ack that arrives during the move, and one that the move waits for', async () => {
    const { groupId, chatId, movedChatId, move, join } = await newGroup();
    await join();
    await join();
    const [first, second] = await lease();
    if (first === undefined || second === undefined) throw new Error('Two joins write two.');
    /** Does the work and then waits, before its database transaction ends. */
    const holding = (work: () => Promise<unknown>) => (pause: () => Promise<void>) =>
      backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
        await work();
        await pause();
      });

    await overlapAtPause(
      backend,
      holding(() => ack(first.id)),
      () => move(),
    );

    expect(await storedChatIds(groupId)).toEqual([
      { chatId, acked: true },
      { chatId: movedChatId, acked: false },
    ]);

    const moveBack = () =>
      backend
        .get(MigrateChat)
        .execute({ channel: 'telegram', chatId: movedChatId, newChatId: chatId });
    await overlapAtPause(backend, holding(moveBack), () => ack(second.id));

    expect(await storedChatIds(groupId)).toEqual([
      { chatId, acked: true },
      { chatId, acked: true },
    ]);
  });

  it.each(['active', 'ended'])(
    'fails with a plain error, and changes nothing, when an %s Group has the new id',
    async (state) => {
      const { groupId, chatId, move, join } = await newGroup();
      await join();
      const other = await newGroup();
      if (state === 'ended') {
        await backend
          .get<Kysely<Database>>(DATABASE)
          .updateTable('groups')
          .set({ ended_at: new Date() })
          .where('id', '=', other.groupId)
          .execute();
      }

      // Postgres's own error, which becomes a logged `500`. A refusal would become a `409`.
      expect(await refusalOf(move(groups, other.chatId))).toMatchObject({
        constraint: 'chat_links_one_group_per_chat',
      });

      expect(await groups.findByChat('telegram', chatId)).toMatchObject({ id: groupId });
      expect(await storedChatIds(groupId)).toEqual([{ chatId, acked: false }]);
    },
  );

  it('changes nothing when the unit of work fails after the move', async () => {
    const { groupId, chatId, move, join } = await newGroup();
    await join();

    const failing = backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      await move();
      throw new Error('It fails after the move.');
    });

    await expect(failing).rejects.toThrow('It fails after the move.');
    expect(await groups.findByChat('telegram', chatId)).toMatchObject({ id: groupId });
    expect(await storedChatIds(groupId)).toEqual([{ chatId, acked: false }]);
  });
});
