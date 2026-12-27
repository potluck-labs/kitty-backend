import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { LinkChat } from '../../src/groups/application/link-chat.js';
import { RenameGroup } from '../../src/groups/application/rename-group.js';
import { UnlinkChat } from '../../src/groups/application/unlink-chat.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import type { Id } from '../../src/shared/ids.js';
import { ChatNotLinked } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { issueLinkCode, newGroupIn } from '../support/groups.js';
import { overlapWritingGroup } from '../support/overlap.js';

/** Unlinking a chat with the real database adapters, logged in as `kitty_app`. */
describe('unlinking a chat against Postgres', () => {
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

  /** A Group that a new User made from a chat of its own. */
  async function newGroup() {
    const actor = newActor();
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: actor,
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const chatId = `-${nextChat++}`;
    const { id: groupId } = await backend.get(CreateGroup).execute({
      userId,
      channel: 'telegram',
      chat: { chatId, title: 'The flat' },
    });
    /** Unlinks the chat as the maker, or for `null` as a Channel call. */
    const unlink = (asUser: Id | null = userId, repository = groups) =>
      new UnlinkChat(
        repository,
        backend.get(UsersFrontDesk),
        backend.get(NotificationsFrontDesk),
        backend.get<UnitOfWork>(UNIT_OF_WORK),
      ).execute({ userId: asUser, channel: 'telegram', chatId });
    const rename = (repository = groups) =>
      new RenameGroup(
        repository,
        backend.get(UsersFrontDesk),
        backend.get(NotificationsFrontDesk),
        backend.get<UnitOfWork>(UNIT_OF_WORK),
      ).execute({ userId, channel: 'telegram', groupId, name: 'Lisbon trip' });
    return { actor, userId, groupId, chatId, unlink, rename };
  }

  /** What the work was refused with. */
  function refusalOf(work: Promise<unknown>): Promise<unknown> {
    return work.then(
      () => 'It was not refused.',
      (error: unknown) => error,
    );
  }

  it('deletes only the link of this Group, and keeps the rest of it', async () => {
    const { groupId, chatId, unlink } = await newGroup();
    const other = await newGroup();
    const before = await groups.findById(groupId);

    await unlink();

    expect(await groups.findByChat('telegram', chatId)).toBeUndefined();
    expect(await groups.findById(groupId)).toEqual({ ...before, chatLinks: [] });
    expect(await groups.findByChat('telegram', other.chatId)).toMatchObject({ id: other.groupId });
  });

  it('stores a chat_unlinked for the old chat, or for the Members in a Channel call', async () => {
    const byMember = await newGroup();
    const byChannel = await newGroup();

    await byMember.unlink();
    await byChannel.unlink(null);

    expect(await lease()).toMatchObject([
      {
        type: 'chat_unlinked',
        recipient: {
          kind: 'group',
          groupId: byMember.groupId,
          externalChatId: byMember.chatId,
        },
        data: { unlinked_by: { name: 'Ana' }, reason: null },
      },
      {
        type: 'chat_unlinked',
        recipient: { kind: 'user', userId: byChannel.userId, externalId: byChannel.actor },
        data: { unlinked_by: null, reason: null },
      },
    ]);
  });

  it('lets the chat get another Group, and the Group another chat', async () => {
    const { userId, groupId, chatId, unlink } = await newGroup();
    const other = await newGroupIn(backend);
    await unlink();
    const link = async (group: { userId: Id; groupId: Id }, toChat: string) => {
      const { code: linkCode } = await issueLinkCode(backend, group);
      await backend.get(LinkChat).execute({
        userId: group.userId,
        channel: 'telegram',
        linkCode,
        chatId: toChat,
        title: 'Again',
      });
    };

    await link(other, chatId);
    await link({ userId, groupId }, `${chatId}0`);

    expect(await groups.findByChat('telegram', chatId)).toMatchObject({ id: other.groupId });
    expect(await groups.findByChat('telegram', `${chatId}0`)).toMatchObject({ id: groupId });
  });

  it('refuses the second of two unlinks at once, and tells the Group once', async () => {
    const { userId, unlink } = await newGroup();

    const [, refusal] = await overlapWritingGroup(
      backend,
      (pausing) => unlink(userId, pausing),
      () => refusalOf(unlink(null)),
    );

    expect(refusal).toBeInstanceOf(ChatNotLinked);
    expect(await lease()).toMatchObject([{ recipient: { kind: 'group' } }]);
  });

  it('keeps the name that a rename at the same time gave the Group', async () => {
    const { groupId, unlink, rename } = await newGroup();

    await overlapWritingGroup(
      backend,
      (pausing) => rename(pausing),
      () => unlink(),
    );

    expect(await groups.findById(groupId)).toMatchObject({ name: 'Lisbon trip', chatLinks: [] });
  });

  it('sends nothing to the chat from a rename that waits for the unlink', async () => {
    const { userId, groupId, unlink, rename } = await newGroup();

    await overlapWritingGroup(
      backend,
      (pausing) => unlink(userId, pausing),
      () => rename(),
    );

    expect(await groups.findById(groupId)).toMatchObject({ name: 'Lisbon trip', chatLinks: [] });
    // The rename tells no one: the chat is gone, and Ana is the only Member.
    expect((await lease()).map(({ type }) => type)).toEqual(['chat_unlinked']);
  });
});
