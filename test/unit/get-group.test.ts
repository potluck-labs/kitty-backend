import { describe, expect, it } from 'vitest';
import { GetGroup } from '../../src/groups/application/get-group.js';
import { newPersonalGroup } from '../../src/groups/domain/group.js';
import { NotFound } from '../../src/shared/refusals.js';
import { InMemoryGroups } from '../support/fakes.js';

/** Reading a Group over the fakes: Ana's Personal Group, and Flat 3B, which Ben owns. */
async function setUp() {
  const groups = new InMemoryGroups();
  await groups.add(
    newPersonalGroup({
      ids: { group: 'ana-personal', member: 'ana-in-personal' },
      userId: 'ana',
      firstName: 'Ana',
    }),
  );
  await groups.add({
    id: 'flat',
    name: 'Flat 3B',
    ownerUserId: 'ben',
    personalUserId: null,
    inviteCode: 'flat-code',
    members: [
      { id: 'ana-in-flat', userId: 'ana', name: 'Ana', nameKey: 'ana' },
      { id: 'ben-in-flat', userId: 'ben', name: 'Ben', nameKey: 'ben' },
    ],
  });
  const getGroup = new GetGroup(groups);
  return {
    groups,
    get: (userId: string, groupId: string) => getGroup.execute({ userId, groupId }),
  };
}

describe('reading a Group', () => {
  it('gives a Member its name, Group owner, and Members', async () => {
    const { get } = await setUp();

    expect(await get('ana', 'flat')).toEqual({
      id: 'flat',
      name: 'Flat 3B',
      isPersonal: false,
      ownerMemberId: 'ben-in-flat',
      members: [
        { id: 'ana-in-flat', name: 'Ana', isPlaceholder: false },
        { id: 'ben-in-flat', name: 'Ben', isPlaceholder: false },
      ],
    });
  });

  it('gives a User their Personal Group, which they own', async () => {
    const { get } = await setUp();

    expect(await get('ana', 'ana-personal')).toMatchObject({
      name: 'Personal',
      isPersonal: true,
      ownerMemberId: 'ana-in-personal',
    });
  });

  it.each([
    ['a User who is not a Member', 'cem', 'flat'],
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
