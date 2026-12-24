import { describe, expect, it } from 'vitest';
import { problemResponse } from '../../src/http/problem.filter.js';
import {
  type Account,
  findAccount,
  findRealAccount,
  newUser,
  type User,
} from '../../src/users/domain/user.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');

const BANK: Account = {
  id: 'ana-bank',
  name: 'Bank',
  nameKey: 'bank',
  openedAt: NOW,
  closedAt: null,
};
const OLD_CARD: Account = {
  id: 'ana-old-card',
  name: 'Old card',
  nameKey: 'oldcard',
  openedAt: NOW,
  closedAt: NOW,
};

/** Ana, who has Untracked money, Bank, and the Closed Account Old card. */
function ana(): User {
  const user = newUser({
    ids: {
      user: 'ana',
      channelIdentity: 'ana-telegram',
      untrackedMoney: 'ana-untracked',
      personalGroup: 'personal',
    },
    channel: 'telegram',
    channelUserId: '1001',
    username: 'ana',
    noticeVersion: 1,
    acceptedAt: NOW,
  });
  return { ...user, defaultAccountId: BANK.id, accounts: [...user.accounts, BANK, OLD_CARD] };
}

/** The problem a User gets when this refuses their request. */
function problemOf(refused: () => unknown): unknown {
  try {
    refused();
  } catch (error) {
    return JSON.parse(problemResponse(error).body);
  }
  return expect.fail('Nothing was refused.');
}

describe("finding one of the User's own Accounts", () => {
  it('finds open and Closed ones, and Untracked money', () => {
    expect(findAccount(ana(), 'ana-bank')).toEqual(BANK);
    expect(findAccount(ana(), 'ana-old-card')).toEqual(OLD_CARD);
    expect(findAccount(ana(), 'ana-untracked')).toMatchObject({ name: 'Untracked' });
  });

  it('refuses an Account the User does not have with 404 not_found', () => {
    expect(problemOf(() => findAccount(ana(), 'bea-bank'))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });
});

describe("finding a real Account of the User's own", () => {
  it('finds open and Closed ones', () => {
    expect(findRealAccount(ana(), 'ana-bank')).toEqual(BANK);
    expect(findRealAccount(ana(), 'ana-old-card')).toEqual(OLD_CARD);
  });

  it("refuses the User's Untracked money with 409 untracked_money_restricted", () => {
    expect(problemOf(() => findRealAccount(ana(), 'ana-untracked'))).toMatchObject({
      status: 409,
      code: 'untracked_money_restricted',
    });
  });

  it("refuses another User's Untracked money with 404 not_found, as any id it can't find", () => {
    expect(problemOf(() => findRealAccount(ana(), 'bea-untracked'))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });
});
