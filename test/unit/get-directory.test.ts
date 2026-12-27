import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { GetDirectory } from '../../src/users/application/get-directory.js';
import type { Channel } from '../../src/shared/channel.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newUser } from '../../src/users/domain/user.js';
import {
  countingRandom,
  fakeLedger,
  fixedClock,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const NOW = new Date('2026-12-21T09:00:00.000Z');

/** Sign-up and the directory over the same fakes. */
function kitty() {
  const users = new InMemoryUsers();
  const clock = fixedClock(NOW);
  const random = countingRandom();
  const groupRepository = new InMemoryGroups();
  const groups = new GroupsFrontDesk(groupRepository, clock, random);
  const ledger = fakeLedger({ clock, random });
  const signUp = new SignUp(
    users,
    groups,
    ledger,
    passThroughUnitOfWork,
    [{ version: 1, markdown: 'Version 1' }],
    clock,
    random,
  );
  return {
    users,
    groupRepository,
    getDirectory: new GetDirectory(users, groups, ledger),
    signUpAna: (username: string | undefined) =>
      signUp.execute({
        channel: 'telegram',
        channelUserId: '1001',
        username,
        noticeVersion: 1,
        firstName: 'Ana',
      }),
  };
}

describe('the directory', () => {
  it('of a new User has their Personal Group, its Categories, and Untracked money', async () => {
    const { users, getDirectory, signUpAna } = kitty();
    const { userId, personalGroup } = await signUpAna('ana');

    const directory = await getDirectory.execute({ userId, channel: 'telegram' });

    expect(directory).toMatchObject({ userId, timeZone: 'Europe/Berlin' });
    expect(directory.groups).toHaveLength(1);
    const [group] = directory.groups;
    expect(group).toMatchObject({
      id: personalGroup.id,
      name: 'Personal',
      isPersonal: true,
      hasChat: false,
    });
    expect(group?.members).toEqual([
      {
        id: expect.any(String) as string,
        name: 'Ana',
        username: 'ana',
        isMe: true,
        isPlaceholder: false,
      },
    ]);
    expect(group?.categories.map(({ name }) => name)).toEqual([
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
    expect(directory.accounts).toEqual([
      {
        id: (await users.findById(userId))?.untrackedMoneyId,
        name: 'Untracked',
        isDefault: false,
        isUntracked: true,
        isClosed: false,
      },
    ]);
  });

  it('says a Group has a chat only to the Channel that the chat is in', async () => {
    const { groupRepository, getDirectory, signUpAna } = kitty();
    const { userId } = await signUpAna('ana');
    await groupRepository.add({
      id: 'flat',
      name: 'Flat 3B',
      ownerUserId: userId,
      personalUserId: null,
      inviteCode: 'flat-code',
      chatLinks: [{ channel: 'telegram', chatId: '-1001', title: 'Flat 3B' }],
      members: [{ id: 'ana-in-flat', userId, name: 'Ana', nameKey: 'ana' }],
    });
    const chatIn = async (channel: Channel) => {
      const { groups } = await getDirectory.execute({ userId, channel });
      return groups.find(({ id }) => id === 'flat')?.hasChat;
    };

    expect(await chatIn('telegram')).toBe(true);
    // Telegram is the only Channel yet.
    expect(await chatIn('other' as Channel)).toBe(false);
  });

  it('marks a Placeholder Member, who has no username and is not the sender', async () => {
    const { groupRepository, getDirectory, signUpAna } = kitty();
    const { userId } = await signUpAna('ana');
    await groupRepository.add({
      id: 'home',
      name: 'Home',
      ownerUserId: userId,
      personalUserId: null,
      inviteCode: 'home-code',
      chatLinks: [],
      members: [
        { id: 'ana-in-home', userId, name: 'Ana', nameKey: 'ana' },
        {
          id: 'dad-in-home',
          userId: null,
          untrackedMoneyId: 'dad-untracked',
          name: 'Dad',
          nameKey: 'dad',
        },
      ],
    });

    const { groups } = await getDirectory.execute({ userId, channel: 'telegram' });

    expect(groups.find(({ id }) => id === 'home')?.members).toEqual([
      { id: 'ana-in-home', name: 'Ana', username: 'ana', isMe: true, isPlaceholder: false },
      { id: 'dad-in-home', name: 'Dad', username: null, isMe: false, isPlaceholder: true },
    ]);
  });

  it('gives a null username for a User without one', async () => {
    const { getDirectory, signUpAna } = kitty();
    const { userId } = await signUpAna(undefined);

    const directory = await getDirectory.execute({ userId, channel: 'telegram' });

    expect(directory.groups[0]?.members).toMatchObject([{ name: 'Ana', username: null }]);
  });

  it('marks the Default Account and a Closed Account, and leaves out a deleted one', async () => {
    const { users, getDirectory } = kitty();
    const user = newUser({
      ids: {
        user: 'ben',
        channelIdentity: 'ben-telegram',
        untrackedMoney: 'account-1',
        personalGroup: 'personal',
      },
      channel: 'telegram',
      channelUserId: '1002',
      username: 'ben',
      noticeVersion: 1,
      acceptedAt: NOW,
    });
    await users.add({
      ...user,
      defaultAccountId: 'account-2',
      accounts: [
        ...user.accounts,
        { id: 'account-2', name: 'Cash', nameKey: 'cash', openedAt: NOW, closedAt: null },
        { id: 'account-3', name: 'Old bank', nameKey: 'oldbank', openedAt: NOW, closedAt: NOW },
        { id: 'account-4', name: 'Csah', nameKey: 'csah', openedAt: NOW, closedAt: null },
      ],
    });
    users.deleteAccount('account-4');

    const { accounts } = await getDirectory.execute({ userId: 'ben', channel: 'telegram' });

    expect(accounts).toEqual([
      { id: 'account-1', name: 'Untracked', isDefault: false, isUntracked: true, isClosed: false },
      { id: 'account-2', name: 'Cash', isDefault: true, isUntracked: false, isClosed: false },
      { id: 'account-3', name: 'Old bank', isDefault: false, isUntracked: false, isClosed: true },
    ]);
  });
});
