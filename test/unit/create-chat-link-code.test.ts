import { describe, expect, it } from 'vitest';
import { CreateChatLinkCode } from '../../src/groups/application/create-chat-link-code.js';
import { type ChatLink, newGroup, newPersonalGroup } from '../../src/groups/domain/group.js';
import { NotFound } from '../../src/shared/refusals.js';
import {
  countingRandom,
  fixedClock,
  InMemoryGroups,
  InMemoryLinkCodes,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');
const ONE_HOUR_LATER = new Date('2026-12-27T10:00:00.000Z');

/**
 * Issuing Link codes over the fakes. Ana has her Personal Group and made four others: "flat" and
 * "trip" have no chat, "linked" has one, and "ended" has ended.
 */
async function setUp() {
  const groups = new InMemoryGroups();
  const linkCodes = new InMemoryLinkCodes();
  const personal = newPersonalGroup({
    ids: { group: 'ana-personal', member: 'ana-in-personal' },
    userId: 'ana',
    firstName: 'Ana',
  });
  await groups.add(personal);
  const add = (id: string, chatLink: ChatLink | null) =>
    groups.add(
      newGroup({
        ids: { group: id, member: `ana-in-${id}` },
        inviteCode: `${id}-invite-code`,
        chatLink,
        name: 'Flat 3B',
        userId: 'ana',
        currentGroups: [personal],
      }),
    );
  await add('flat', null);
  await add('trip', null);
  await add('linked', { channel: 'telegram', chatId: '-1001', title: 'The flat' });
  await add('ended', null);
  groups.end('ended');
  const createChatLinkCode = new CreateChatLinkCode(
    groups,
    linkCodes,
    passThroughUnitOfWork,
    fixedClock(NOW),
    countingRandom(),
  );
  return {
    linkCodes,
    issue: (userId = 'ana', groupId = 'flat') =>
      createChatLinkCode.execute({ userId, channel: 'telegram', groupId }),
  };
}

describe('issuing a Link code', () => {
  it('gives a Member a code for the Group that expires in 1 hour', async () => {
    const { issue, linkCodes } = await setUp();

    const { code, expiresAt } = await issue();

    expect(code).toMatch(/^[A-Za-z0-9_-]{22,32}$/);
    expect(expiresAt).toEqual(ONE_HOUR_LATER);
    expect(await linkCodes.find(code)).toEqual({
      code,
      groupId: 'flat',
      expiresAt: ONE_HOUR_LATER,
      usedAt: null,
    });
  });

  it('cancels the code before it, but not the code of another Group', async () => {
    const { issue, linkCodes } = await setUp();
    const { code: trip } = await issue('ana', 'trip');
    const { code: first } = await issue();

    const { code: second } = await issue();

    expect(await linkCodes.find(first)).toBeUndefined();
    expect(await linkCodes.find(second)).toMatchObject({ groupId: 'flat' });
    expect(await linkCodes.find(trip)).toMatchObject({ groupId: 'trip' });
  });

  it.each([
    ['a User who is not a Member', 'ben', 'flat'],
    ["another User's Personal Group", 'ben', 'ana-personal'],
    ['a User who is not a Member of a Group with a chat', 'ben', 'linked'],
    ['an unknown id', 'ana', 'nowhere'],
    ['an ended Group', 'ana', 'ended'],
  ])('refuses %s with NotFound', async (_case, userId, groupId) => {
    const { issue } = await setUp();

    await expect(issue(userId, groupId)).rejects.toThrow(NotFound);
  });

  it('refuses a Personal Group with personal_group_restricted', async () => {
    const { issue } = await setUp();

    await expect(issue('ana', 'ana-personal')).rejects.toMatchObject({
      code: 'personal_group_restricted',
    });
  });

  it('refuses a Group that has a chat with group_already_linked', async () => {
    const { issue } = await setUp();

    await expect(issue('ana', 'linked')).rejects.toMatchObject({ code: 'group_already_linked' });
  });
});
