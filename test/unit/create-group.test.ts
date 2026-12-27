import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');

/** Making a Group over the fakes, for Ana, who has just signed up. */
async function setUp() {
  const users = new InMemoryUsers();
  const groups = new InMemoryGroups();
  const categories = new InMemoryCategories();
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const ledger = fakeLedger({ clock, random, categories });
  const { userId, personalGroup } = await new SignUp(
    users,
    new GroupsFrontDesk(groups, clock, random),
    ledger,
    passThroughUnitOfWork,
    [{ version: 1, markdown: 'Version 1' }],
    clock,
    random,
  ).execute({
    channel: 'telegram',
    channelUserId: '1001',
    username: 'ana',
    noticeVersion: 1,
    firstName: 'Ana',
  });
  const createGroup = new CreateGroup(
    groups,
    new UsersFrontDesk(users, new KeepUsername(users, passThroughUnitOfWork), []),
    ledger,
    passThroughUnitOfWork,
    clock,
    random,
  );
  return {
    userId,
    groups,
    categories,
    create: (name: string) => createGroup.execute({ userId, name }),
    /** Gives Ana's Member in her Personal Group another name. */
    renameInPersonalGroup: async (name: string, nameKey: string) => {
      const personal = await groups.findById(personalGroup.id);
      if (personal === undefined) throw new Error('Ana has no Personal Group.');
      const members = personal.members.map((member) => ({ ...member, name, nameKey }));
      await groups.add({ ...personal, members });
    },
  };
}

describe('making a Group', () => {
  it('gives it the maker as only Member and Group owner, and the default Categories', async () => {
    const { create, userId, groups, categories } = await setUp();

    const group = await create('Lisbon trip');

    expect(group).toEqual({
      id: group.id,
      name: 'Lisbon trip',
      isPersonal: false,
      ownerMemberId: group.members[0]?.id,
      members: [{ id: expect.any(String) as string, name: 'Ana', isPlaceholder: false }],
    });
    expect(await groups.findById(group.id)).toEqual({
      id: group.id,
      name: 'Lisbon trip',
      ownerUserId: userId,
      personalUserId: null,
      inviteCode: expect.stringMatching(/^[A-Za-z0-9_-]{22,32}$/) as string,
      members: [{ id: group.ownerMemberId, userId, name: 'Ana', nameKey: 'ana' }],
    });
    const inOrder = await categories.listForGroup(group.id);
    expect(inOrder.map(({ name }) => name)).toEqual([
      'Groceries',
      'Eating out',
      'Household',
      'Rent',
      'Utilities',
      'Transport',
      'Travel',
      'Entertainment',
      'Shopping',
      'Gifts',
      'Other',
    ]);
  });

  it('names the maker as their Member in their Personal Group is named now', async () => {
    const { create, groups, renameInPersonalGroup } = await setUp();
    await create('Flat 3B');
    await renameInPersonalGroup('Ana B.', 'anab');

    const group = await create('Lisbon trip');

    expect(group.members).toMatchObject([{ name: 'Ana B.' }]);
    const stored = await groups.findById(group.id);
    expect(stored?.members).toMatchObject([{ name: 'Ana B.', nameKey: 'anab' }]);
  });

  it('takes a name that another Group of the maker has', async () => {
    const { create } = await setUp();
    const first = await create('Lisbon trip');

    const second = await create('Lisbon trip');

    expect(second).toMatchObject({ name: 'Lisbon trip' });
    expect(second.id).not.toBe(first.id);
  });

  it.each([
    ['🏠🏠', 'name_invalid'],
    ['', 'name_invalid'],
    ['a'.repeat(65), 'name_invalid'],
    ['Personal', 'name_reserved'],
    ['PERSONAL!', 'name_reserved'],
    // Postgres stores no NUL character, and half of a surrogate pair only damaged.
    ['Trip\u0000', 'name_invalid'],
    ['Trip\ud800', 'name_invalid'],
  ])('refuses the name %j with %s', async (name, code) => {
    const { create, groups } = await setUp();

    await expect(create(name)).rejects.toMatchObject({ errors: [{ field: 'name', code }] });

    expect(groups.all()).toMatchObject([{ name: 'Personal' }]);
  });

  it('takes a name of 64 characters, counting each emoji as one', async () => {
    const { create } = await setUp();
    const name = `Trip${'🏠'.repeat(60)}`;

    await expect(create(name)).resolves.toMatchObject({ name });
  });

  it('refuses the 51st Group with limit_reached, not counting an ended one', async () => {
    const { create, groups } = await setUp();
    // The Personal Group is the first of the 50.
    const second = await create('Group 2');
    for (let number = 3; number <= 50; number++) await create(`Group ${number}`);

    await expect(create('One more')).rejects.toMatchObject({
      code: 'limit_reached',
      limit: 'user_groups',
    });
    expect(groups.all()).toHaveLength(50);

    groups.end(second.id);
    await expect(create('One more')).resolves.toMatchObject({ name: 'One more' });
  });
});
