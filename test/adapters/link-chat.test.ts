import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  LINK_CODE_REPOSITORY,
  type LinkCodeRepository,
} from '../../src/groups/application/link-code-repository.js';
import { LinkChat } from '../../src/groups/application/link-chat.js';
import { RenameGroup } from '../../src/groups/application/rename-group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { systemClock } from '../../src/shared/clock.js';
import { LinkCodeUnknown } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { type Backend, startBackend } from '../support/backend.js';
import { issueLinkCode, newGroupIn } from '../support/groups.js';
import { overlapIssuing, overlapWritingGroup } from '../support/overlap.js';

/** Linking a chat with the real database adapters, logged in as `kitty_app`. */
describe('linking a chat against Postgres', () => {
  let backend: Backend;
  let groups: GroupRepository;

  beforeAll(async () => {
    backend = await startBackend();
    groups = backend.get(GROUP_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** A Group that a new User made, and a Link code for it. */
  async function newGroup() {
    const group = await newGroupIn(backend);
    const { userId, groupId } = group;
    const { code: linkCode } = await issueLinkCode(backend, group);
    /** Links the chat as the maker, on this repository when one is given. */
    const link = (chatId: string, repository?: GroupRepository) =>
      linkChat(repository).execute({
        userId,
        channel: 'telegram',
        linkCode,
        chatId,
        title: 'The flat',
      });
    return { userId, groupId, group, link };
  }

  function linkChat(repository?: GroupRepository): LinkChat {
    if (repository === undefined) return backend.get(LinkChat);
    return new LinkChat(
      repository,
      backend.get<LinkCodeRepository>(LINK_CODE_REPOSITORY),
      backend.get(UsersFrontDesk),
      backend.get(NotificationsFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
    );
  }

  /** What the work was refused with. */
  function refusalOf(work: Promise<unknown>): Promise<unknown> {
    return work.then(
      () => 'It was not refused.',
      (error: unknown) => error,
    );
  }

  it('stores the chat, which the Group keeps when it is renamed', async () => {
    const { userId, groupId, link } = await newGroup();

    await link('-1001');
    await backend
      .get(RenameGroup)
      .execute({ userId, channel: 'telegram', groupId, name: 'Lisbon trip' });

    expect(await groups.findByChat('telegram', '-1001')).toMatchObject({
      id: groupId,
      name: 'Lisbon trip',
      chatLinks: [{ channel: 'telegram', chatId: '-1001', title: 'The flat' }],
    });
  });

  it('makes one link when two links with one code arrive at once', async () => {
    const { groupId, link } = await newGroup();

    const [linked, refusal] = await overlapWritingGroup(
      backend,
      (pausing) => link('-1002', pausing),
      () => refusalOf(link('-1003')),
    );

    expect(linked).toMatchObject({ id: groupId });
    expect(refusal).toMatchObject({ code: 'link_code_used' });
    expect((await groups.findById(groupId))?.chatLinks).toMatchObject([{ chatId: '-1002' }]);
    expect(await groups.findByChat('telegram', '-1003')).toBeUndefined();
  });

  it('refuses a new code for a Group that a chat is being linked to', async () => {
    const { groupId, group, link } = await newGroup();

    const [linked, refusal] = await overlapWritingGroup(
      backend,
      (pausing) => link('-1006', pausing),
      () => refusalOf(issueLinkCode(backend, group)),
    );

    expect(linked).toMatchObject({ id: groupId });
    expect(refusal).toMatchObject({ code: 'group_already_linked' });
  });

  it('refuses a code while a newer one is being issued, which then works', async () => {
    const { userId, groupId, group, link } = await newGroup();

    const [newer, refusal] = await overlapIssuing(
      backend,
      (pausing) => issueLinkCode(backend, group, pausing),
      () => refusalOf(link('-1007')),
    );

    expect(refusal).toBeInstanceOf(LinkCodeUnknown);
    expect((await groups.findById(groupId))?.chatLinks).toEqual([]);
    const request = { userId, chatId: '-1007', title: 'The flat' };
    await expect(
      linkChat().execute({ ...request, channel: 'telegram', linkCode: newer.code }),
    ).resolves.toMatchObject({ id: groupId });
  });

  it('links a chat to one Group when two arrive at once, and leaves the other code valid', async () => {
    const [flat, trip] = [await newGroup(), await newGroup()];

    // The trip's request finds no link, and the flat's then commits before the trip is saved.
    const [refusal] = await overlapWritingGroup(
      backend,
      (pausing) => refusalOf(trip.link('-1004', pausing)),
      () => flat.link('-1004'),
    );

    expect(refusal).toMatchObject({ code: 'chat_already_linked' });
    expect(await groups.findByChat('telegram', '-1004')).toMatchObject({ id: flat.groupId });
    await expect(trip.link('-1005')).resolves.toMatchObject({ id: trip.groupId });
  });
});
