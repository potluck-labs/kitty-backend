import { describe, expect, it } from 'vitest';
import { RenameMember } from '../../src/groups/application/rename-member.js';
import { NotFound, NotPermitted } from '../../src/shared/refusals.js';
import { InMemoryGroups, passThroughUnitOfWork } from '../support/fakes.js';

/**
 * Renaming Members over the fakes. Ana, Ben, and the Placeholder Member Dad are the Members of
 * "Flat 3B", and Ana is its Group owner. Ben is also in "Lisbon trip" and in his Personal Group.
 */
async function setUp() {
  const groups = new InMemoryGroups();
  await groups.add({
    id: 'flat',
    name: 'Flat 3B',
    ownerUserId: 'ana',
    personalUserId: null,
    inviteCode: 'flat-code',
    chatLinks: [],
    members: [
      { id: 'ana-in-flat', userId: 'ana', name: 'Ana', nameKey: 'ana' },
      { id: 'ben-in-flat', userId: 'ben', name: 'Ben', nameKey: 'ben' },
      {
        id: 'dad-in-flat',
        userId: null,
        untrackedMoneyId: 'untracked-of-dad',
        name: 'Dad',
        nameKey: 'dad',
      },
    ],
  });
  await groups.add({
    id: 'trip',
    name: 'Lisbon trip',
    ownerUserId: 'ben',
    personalUserId: null,
    inviteCode: 'trip-code',
    chatLinks: [],
    members: [{ id: 'ben-in-trip', userId: 'ben', name: 'Ben', nameKey: 'ben' }],
  });
  await groups.add({
    id: 'ben-personal',
    name: 'Personal',
    ownerUserId: 'ben',
    personalUserId: 'ben',
    inviteCode: null,
    chatLinks: [],
    members: [{ id: 'ben-in-personal', userId: 'ben', name: 'Ben', nameKey: 'ben' }],
  });
  const renameMember = new RenameMember(groups, passThroughUnitOfWork);
  return {
    groups,
    /** The Group's current Members. */
    membersOf: async (groupId: string) => (await groups.findById(groupId))?.members,
    /** The names of the Group's current Members, in the order they came. */
    namesIn: async (groupId: string) =>
      (await groups.findById(groupId))?.members.map(({ name }) => name),
    /** Renames Ben in "Flat 3B" as himself, who isn't the Group owner. */
    rename: (
      name: string,
      request: { userId?: string; groupId?: string; memberId?: string } = {},
    ) =>
      renameMember.execute({
        userId: 'ben',
        groupId: 'flat',
        memberId: 'ben-in-flat',
        name,
        ...request,
      }),
  };
}

describe('renaming a Member', () => {
  it('gives a User the new name in that Group only', async () => {
    const { rename, membersOf, namesIn } = await setUp();

    const renamed = await rename('Benny');

    expect(renamed).toEqual({ id: 'ben-in-flat', name: 'Benny', isPlaceholder: false });
    expect(await membersOf('flat')).toContainEqual({
      id: 'ben-in-flat',
      userId: 'ben',
      name: 'Benny',
      nameKey: 'benny',
    });
    expect(await namesIn('flat')).toEqual(['Ana', 'Benny', 'Dad']);
    expect(await namesIn('trip')).toEqual(['Ben']);
    expect(await namesIn('ben-personal')).toEqual(['Ben']);
  });

  it('gives a Placeholder Member the new name, for any Member', async () => {
    const { rename, membersOf } = await setUp();

    const renamed = await rename('Father', { memberId: 'dad-in-flat' });

    expect(renamed).toEqual({ id: 'dad-in-flat', name: 'Father', isPlaceholder: true });
    expect(await membersOf('flat')).toContainEqual({
      id: 'dad-in-flat',
      userId: null,
      untrackedMoneyId: 'untracked-of-dad',
      name: 'Father',
      nameKey: 'father',
    });
  });

  it('gives a User the new name in their Personal Group', async () => {
    const { rename, namesIn } = await setUp();

    await rename('Benny', { groupId: 'ben-personal', memberId: 'ben-in-personal' });

    expect(await namesIn('ben-personal')).toEqual(['Benny']);
    expect(await namesIn('flat')).toEqual(['Ana', 'Ben', 'Dad']);
  });

  it("refuses another User's Member with not_permitted, whatever the name, also for the Group owner", async () => {
    const { rename, namesIn } = await setUp();

    for (const name of ['Anna', 'me', '👴', 'Dad']) {
      await expect(rename(name, { memberId: 'ana-in-flat' })).rejects.toThrow(NotPermitted);
      await expect(rename(name, { userId: 'ana' })).rejects.toThrow(NotPermitted);
    }

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben', 'Dad']);
  });

  it.each([
    ['name_reserved', 'me'],
    ['name_reserved', ' Mé! '],
    ['name_reserved', '@ben'],
    ['name_invalid', '👴'],
    ['name_invalid', ''],
    ['name_invalid', 'b'.repeat(65)],
  ])('refuses a name with %s: "%s"', async (code, name) => {
    const { rename, namesIn } = await setUp();

    for (const memberId of ['ben-in-flat', 'dad-in-flat']) {
      await expect(rename(name, { memberId })).rejects.toMatchObject({
        errors: [{ field: 'name', code }],
      });
    }

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben', 'Dad']);
  });

  it("refuses a name that matches another Member's with name_taken", async () => {
    const { rename, namesIn } = await setUp();

    for (const [memberId, name] of [
      ['ben-in-flat', 'ANA'],
      ['ben-in-flat', 'dad'],
      ['dad-in-flat', 'ben'],
    ] as const) {
      await expect(rename(name, { memberId })).rejects.toMatchObject({ code: 'name_taken' });
    }

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben', 'Dad']);
  });

  it.each(['BEN', 'Bén', 'Ben'])(
    'takes a name that matches only the Member\'s own: "%s"',
    async (name) => {
      const { rename, namesIn } = await setUp();

      await expect(rename(name)).resolves.toMatchObject({ name });

      expect(await namesIn('flat')).toEqual(['Ana', name, 'Dad']);
    },
  );

  it('refuses someone who is not a Member, an unknown Group, and an ended one, before the name', async () => {
    const { rename, groups } = await setUp();

    for (const name of ['Benny', 'me']) {
      await expect(rename(name, { userId: 'eve' })).rejects.toThrow(NotFound);
      await expect(rename(name, { userId: 'eve', memberId: 'dad-in-flat' })).rejects.toThrow(
        NotFound,
      );
      await expect(rename(name, { groupId: 'other' })).rejects.toThrow(NotFound);
    }
    groups.end('flat');
    await expect(rename('Benny')).rejects.toThrow(NotFound);
  });

  it('refuses a Member who is not in the Group with not_found, before the name', async () => {
    const { rename, namesIn } = await setUp();

    for (const name of ['Benny', 'me']) {
      await expect(rename(name, { memberId: 'unknown' })).rejects.toThrow(NotFound);
      await expect(rename(name, { memberId: 'ben-in-trip' })).rejects.toThrow(NotFound);
    }

    expect(await namesIn('trip')).toEqual(['Ben']);
  });
});
