import { describe, expect, it } from 'vitest';
import { AddPlaceholderMember } from '../../src/groups/application/add-placeholder-member.js';
import { NotFound } from '../../src/shared/refusals.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import {
  countingRandom,
  fixedClock,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');

/**
 * Adding Placeholder Members over the fakes. Ana and Ben are the Members of "Flat 3B", and Ana is
 * its Group owner. Ben also has his Personal Group, `ben-personal`.
 */
async function setUp() {
  const users = new InMemoryUsers();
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
    ],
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
  const addPlaceholderMember = new AddPlaceholderMember(
    groups,
    new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []),
    passThroughUnitOfWork,
    fixedClock(NOW),
    countingRandom(),
  );
  return {
    users,
    groups,
    /** The names of the Group's current Members, in alphabetical order. */
    namesIn: async (groupId: string) =>
      (await groups.findById(groupId))?.members.map(({ name }) => name).toSorted(),
    /** Adds a Placeholder Member as Ben, who isn't the Group owner. */
    add: (name: string, request: { userId?: string; groupId?: string } = {}) =>
      addPlaceholderMember.execute({ userId: 'ben', groupId: 'flat', name, ...request }),
  };
}

describe('adding a Placeholder Member', () => {
  it('adds a Member with no User and its own Untracked money, for any Member', async () => {
    const { add, groups, users } = await setUp();

    const dad = await add('Dad');

    expect(dad).toEqual({ id: expect.any(String) as string, name: 'Dad', isPlaceholder: true });
    const added = (await groups.findById('flat'))?.members.find(({ id }) => id === dad.id);
    expect(added).toMatchObject({ userId: null, name: 'Dad', nameKey: 'dad' });
    const untrackedMoney = users.untrackedMoneyOfPlaceholder(dad.id);
    expect(untrackedMoney).toMatchObject({ name: 'Untracked', openedAt: null });
    expect(added).toHaveProperty('untrackedMoneyId', untrackedMoney?.id);
  });

  it.each([
    ['name_reserved', 'me'],
    ['name_reserved', 'ME'],
    ['name_reserved', ' Mé! '],
    ['name_reserved', '@dad'],
    ['name_invalid', '@'],
    ['name_invalid', '👴'],
    ['name_invalid', ''],
    ['name_invalid', 'b'.repeat(65)],
    ['name_invalid', `@${'b'.repeat(64)}`],
  ])('refuses a name with %s: "%s"', async (code, name) => {
    const { add, namesIn } = await setUp();

    await expect(add(name)).rejects.toMatchObject({ errors: [{ field: 'name', code }] });

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben']);
  });

  it.each(['b'.repeat(64), 'Dad @ home', 'Mel'])('takes the name "%s"', async (name) => {
    const { add, namesIn } = await setUp();

    await expect(add(name)).resolves.toMatchObject({ name });

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben', name]);
  });

  it("refuses a name that matches another Placeholder Member's with name_taken", async () => {
    const { add, namesIn } = await setUp();
    await add('Dad');

    await expect(add('dad')).rejects.toMatchObject({ code: 'name_taken' });

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben', 'Dad']);
  });

  it("refuses a name that matches a User Member's with name_taken", async () => {
    const { add, namesIn } = await setUp();

    await expect(add('ANA')).rejects.toMatchObject({ code: 'name_taken' });

    expect(await namesIn('flat')).toEqual(['Ana', 'Ben']);
  });

  it('refuses the 51st Member with limit_reached, Placeholder Members included', async () => {
    const { add, namesIn } = await setUp();
    // Ana and Ben are the first two of the 50.
    for (let number = 3; number <= 50; number++) await add(`Person ${number}`);

    await expect(add('Dad')).rejects.toMatchObject({
      code: 'limit_reached',
      limit: 'group_members',
    });
    await expect(add('ana')).rejects.toMatchObject({ code: 'name_taken' });

    expect(await namesIn('flat')).toHaveLength(50);
  });

  it.each(['Dad', 'me', '👴', 'Ben'])(
    'refuses a Personal Group with personal_group_restricted, whatever the name: "%s"',
    async (name) => {
      const { add, namesIn } = await setUp();

      await expect(add(name, { groupId: 'ben-personal' })).rejects.toMatchObject({
        code: 'personal_group_restricted',
      });

      expect(await namesIn('ben-personal')).toEqual(['Ben']);
    },
  );

  it('refuses someone who is not a Member, an unknown Group, and an ended one, before the name', async () => {
    const { add, groups } = await setUp();

    for (const name of ['Dad', 'me']) {
      await expect(add(name, { userId: 'eve' })).rejects.toThrow(NotFound);
      await expect(add(name, { groupId: 'other' })).rejects.toThrow(NotFound);
      await expect(add(name, { userId: 'ana', groupId: 'ben-personal' })).rejects.toThrow(NotFound);
    }
    groups.end('flat');
    await expect(add('Dad')).rejects.toThrow(NotFound);
  });
});
