import { describe, expect, it } from 'vitest';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import { newGroup, newPersonalGroup } from '../../src/groups/domain/group.js';
import { newInviteCode } from '../../src/groups/domain/invite-code.js';
import { NotFound } from '../../src/shared/refusals.js';
import { countingRandom, InMemoryGroups } from '../support/fakes.js';

/** Reading an Invite code over the fakes: Ana has her Personal Group and made Flat 3B. */
async function setUp() {
  const groups = new InMemoryGroups();
  const personal = newPersonalGroup({
    ids: { group: 'ana-personal', member: 'ana-in-personal' },
    userId: 'ana',
    firstName: 'Ana',
  });
  await groups.add(personal);
  await groups.add(
    newGroup({
      ids: { group: 'flat', member: 'ana-in-flat' },
      inviteCode: 'flat-code',
      chatLink: null,
      name: 'Flat 3B',
      userId: 'ana',
      currentGroups: [personal],
    }),
  );
  const getInviteCode = new GetInviteCode(groups);
  return {
    groups,
    get: (userId: string, groupId: string) => getInviteCode.execute({ userId, groupId }),
  };
}

describe('reading the Invite code of a Group', () => {
  it('gives a Member the code the Group was made with', async () => {
    const { get } = await setUp();

    expect(await get('ana', 'flat')).toBe('flat-code');
  });

  it('refuses a Personal Group with personal_group_restricted', async () => {
    const { get } = await setUp();

    await expect(get('ana', 'ana-personal')).rejects.toMatchObject({
      code: 'personal_group_restricted',
    });
  });

  it.each([
    ['a User who is not a Member', 'ben', 'flat'],
    ["another User's Personal Group", 'ben', 'ana-personal'],
    ['an unknown id', 'ana', 'nowhere'],
  ])('refuses %s with NotFound', async (_case, userId, groupId) => {
    const { get } = await setUp();

    await expect(get(userId, groupId)).rejects.toThrow(NotFound);
  });

  it('refuses an ended Group with NotFound', async () => {
    const { get, groups } = await setUp();
    groups.end('flat');

    await expect(get('ana', 'flat')).rejects.toThrow(NotFound);
  });
});

describe('a new Invite code', () => {
  it('carries at least 128 random bits in at most 32 characters of the contract', () => {
    const lengths: number[] = [];
    const code = newInviteCode({
      bytes: (length) => {
        lengths.push(length);
        // Bytes that plain Base64 writes with `+` and `/`.
        return new Uint8Array(length).fill(0xfb);
      },
    });

    expect(lengths).toHaveLength(1);
    expect(lengths[0]).toBeGreaterThanOrEqual(16);
    expect(code).toMatch(/^[A-Za-z0-9_-]{22,32}$/);
  });

  it('is another one each time', () => {
    const random = countingRandom();

    expect(newInviteCode(random)).not.toBe(newInviteCode(random));
  });
});
