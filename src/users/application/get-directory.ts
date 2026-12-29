import { Inject, Injectable } from '@nestjs/common';
import { type CurrentGroup, GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { findActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface GetDirectoryRequest {
  userId: Id;
  /**
   * The Channel that asks. Members are named by their usernames in it, and
   * `hasChat` is about the chats in it.
   */
  channel: Channel;
}

/** Everything a User can name in a command. */
export interface Directory {
  userId: Id;
  /** An IANA time zone name. */
  timeZone: string;
  groups: DirectoryGroup[];
  accounts: DirectoryAccount[];
}

export interface DirectoryGroup {
  id: Id;
  name: string;
  isPersonal: boolean;
  hasChat: boolean;
  members: DirectoryMember[];
  categories: { id: Id; name: string }[];
}

export interface DirectoryMember {
  id: Id;
  name: string;
  /** Without the `@`, or `null` when the Member has none in the Channel that asks. */
  username: string | null;
  isMe: boolean;
  isPlaceholder: boolean;
}

export interface DirectoryAccount {
  id: Id;
  name: string;
  isDefault: boolean;
  isUntracked: boolean;
  isClosed: boolean;
}

/** Reads everything a User can name, so the bot resolves a command with one call. */
@Injectable()
export class GetDirectory {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly groups: GroupsFrontDesk,
    private readonly ledger: LedgerFrontDesk,
  ) {}

  async execute({ userId, channel }: GetDirectoryRequest): Promise<Directory> {
    const user = await findActingUser(this.users, userId);
    const groups = await this.groups.currentGroupsOf(userId);
    // One lookup for the Members of every Group, not one for each Member.
    const memberUserIds = groups
      .flatMap(({ members }) => members.map((member) => member.userId))
      .filter((memberUserId) => memberUserId !== null);
    const usernames = await this.users.usernamesOf([...new Set(memberUserIds)], channel);

    return {
      userId,
      timeZone: user.timeZone,
      groups: await Promise.all(
        groups.map((group) => this.directoryGroup(group, { userId, channel, usernames })),
      ),
      accounts: user.accounts.map((account) => ({
        id: account.id,
        name: account.name,
        isDefault: account.id === user.defaultAccountId,
        isUntracked: account.id === user.untrackedMoneyId,
        isClosed: account.closedAt !== null,
      })),
    };
  }

  private async directoryGroup(
    group: CurrentGroup,
    asked: { userId: Id; channel: Channel; usernames: ReadonlyMap<Id, string> },
  ): Promise<DirectoryGroup> {
    // A string, because the lint rule sees that the only Channel always equals itself.
    const wantedChannel: string = asked.channel;
    return {
      id: group.id,
      name: group.name,
      isPersonal: group.isPersonal,
      hasChat: group.chats.some(({ channel }) => channel === wantedChannel),
      members: group.members.map((member) => ({
        id: member.id,
        name: member.name,
        username: member.userId === null ? null : (asked.usernames.get(member.userId) ?? null),
        isMe: member.userId === asked.userId,
        isPlaceholder: member.userId === null,
      })),
      categories: await this.ledger.categoriesOf(group.id),
    };
  }
}
