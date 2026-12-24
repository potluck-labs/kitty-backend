import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { type SignUpRequest, SignUp } from '../../src/users/application/sign-up.js';
import {
  countingRandom,
  fixedClock,
  InMemoryBooks,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-17T10:00:00.000Z');
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Sign-up with in-memory repositories and the real front desks of groups and ledger. */
function setUp() {
  const users = new InMemoryUsers();
  const groups = new InMemoryGroups();
  const categories = new InMemoryCategories();
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const signUp = new SignUp(
    users,
    new GroupsFrontDesk(groups, clock, random),
    new LedgerFrontDesk(categories, new InMemoryBooks(), clock, random),
    passThroughUnitOfWork,
    [
      { version: 1, markdown: 'Version 1' },
      { version: 2, markdown: 'Version 2' },
    ],
    clock,
    random,
  );
  return { users, groups, categories, signUp };
}

const ana: SignUpRequest = {
  channel: 'telegram',
  channelUserId: '1001',
  username: 'ana',
  noticeVersion: 2,
  firstName: 'Ana',
};

describe('sign-up', () => {
  it('creates the User with their Channel identity, accepted notice record, and Untracked money', async () => {
    const { users, signUp } = setUp();

    const { userId, personalGroup } = await signUp.execute(ana);

    const user = await users.findById(userId);
    expect(userId).toMatch(UUIDV7);
    expect(user).toEqual({
      id: userId,
      timeZone: 'Europe/Berlin',
      personalGroupId: personalGroup.id,
      untrackedMoneyId: expect.stringMatching(UUIDV7) as unknown,
      defaultAccountId: null,
      channelIdentities: [
        {
          id: expect.stringMatching(UUIDV7) as unknown,
          channel: 'telegram',
          channelUserId: '1001',
          username: 'ana',
        },
      ],
      noticeAcceptances: [{ version: 2, acceptedAt: NOW }],
      accounts: [
        {
          id: user?.untrackedMoneyId,
          name: 'Untracked',
          nameKey: 'untracked',
          openedAt: null,
          closedAt: null,
        },
      ],
    });
  });

  it('creates the Personal Group with the User as Group owner and only Member', async () => {
    const { groups, signUp } = setUp();

    const { userId, personalGroup } = await signUp.execute(ana);

    expect(personalGroup).toEqual({
      id: expect.stringMatching(UUIDV7) as unknown,
      name: 'Personal',
    });
    expect(await groups.findById(personalGroup.id)).toEqual({
      id: personalGroup.id,
      name: 'Personal',
      ownerUserId: userId,
      personalUserId: userId,
      members: [
        { id: expect.stringMatching(UUIDV7) as unknown, userId, name: 'Ana', nameKey: 'ana' },
      ],
    });
  });

  it('creates the 11 default Categories in the Personal Group, in order', async () => {
    const { categories, signUp } = setUp();

    const { personalGroup } = await signUp.execute(ana);

    const created = await categories.listForGroup(personalGroup.id);
    expect(created.map(({ name, nameKey }) => [name, nameKey])).toEqual([
      ['Groceries', 'groceries'],
      ['Eating out', 'eatingout'],
      ['Household', 'household'],
      ['Rent', 'rent'],
      ['Utilities', 'utilities'],
      ['Transport', 'transport'],
      ['Travel', 'travel'],
      ['Entertainment', 'entertainment'],
      ['Shopping', 'shopping'],
      ['Gifts', 'gifts'],
      ['Other', 'other'],
    ]);
    expect(new Set(created.map((category) => category.id)).size).toBe(11);
  });

  it('creates no Account but Untracked money, so the User has no Default Account', async () => {
    const { users, signUp } = setUp();

    const { userId } = await signUp.execute(ana);

    const user = await users.findById(userId);
    expect(user?.accounts.map((account) => account.id)).toEqual([user?.untrackedMoneyId]);
    expect(user?.defaultAccountId).toBeNull();
  });

  it('stores no username when the person has none', async () => {
    const { users, signUp } = setUp();

    const { userId } = await signUp.execute({ ...ana, username: undefined });

    const user = await users.findById(userId);
    expect(user?.channelIdentities[0]?.username).toBeNull();
  });

  describe('names the Member from the first name', () => {
    const sixtyLetters = 'Abcdefghij'.repeat(6);

    it.each([
      ['Ana', 'Ana'],
      ['@ana', 'ana'],
      [sixtyLetters, sixtyLetters.slice(0, 56)],
      ['🏠', 'Member'],
      ['Me', 'Member'],
    ])('%s becomes %s', async (firstName, expected) => {
      const { groups, signUp } = setUp();

      const { personalGroup } = await signUp.execute({ ...ana, firstName });

      const group = await groups.findById(personalGroup.id);
      expect(group?.members.map((member) => member.name)).toEqual([expected]);
    });
  });

  describe('creates nothing', () => {
    it('and refuses with already_registered when the Channel identity has a User', async () => {
      const { users, groups, signUp } = setUp();
      await signUp.execute(ana);

      const again = signUp.execute({ ...ana, firstName: 'Ana again' });

      await expect(again).rejects.toMatchObject({ code: 'already_registered' });
      expect(users.all()).toHaveLength(1);
      expect(groups.all()).toHaveLength(1);
    });

    it('and refuses with notice_version_outdated when the notice is not the current one', async () => {
      const { users, groups, signUp } = setUp();

      const outdated = signUp.execute({ ...ana, noticeVersion: 1 });

      await expect(outdated).rejects.toMatchObject({
        errors: [{ field: 'notice_version', code: 'notice_version_outdated' }],
      });
      expect(users.all()).toEqual([]);
      expect(groups.all()).toEqual([]);
    });

    it('checks already_registered before the notice version', async () => {
      const { signUp } = setUp();
      await signUp.execute(ana);

      const again = signUp.execute({ ...ana, noticeVersion: 1 });

      await expect(again).rejects.toMatchObject({ code: 'already_registered' });
    });
  });
});
