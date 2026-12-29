import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { type Member, newPersonalGroup } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

/** A Group with its current Members, as other modules see it. */
export interface CurrentGroup {
  id: Id;
  name: string;
  isPersonal: boolean;
  members: CurrentMember[];
  /** The chats linked to it, at most one in each Channel. */
  chats: { channel: Channel; chatId: string }[];
}

/**
 * A current Member. Only a Placeholder Member has a `null` User, and only then does this module
 * know the id of their Untracked money (ADR 0012). The users module knows a User's.
 */
export type CurrentMember = { id: Id; name: string } & (
  { userId: Id } | { userId: null; untrackedMoneyId: Id }
);

/** What other modules may ask of the groups module (ADR 0007). */
@Injectable()
export class GroupsFrontDesk {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  /**
   * Creates a User's Personal Group, with the User as its Group owner and only Member, named
   * from their first name. The caller picks the Group's id, because the User's row names it.
   */
  async createPersonalGroup(request: {
    groupId: Id;
    userId: Id;
    firstName: string;
  }): Promise<{ id: Id; name: string }> {
    const group = newPersonalGroup({
      ids: { group: request.groupId, member: newId(this.clock, this.random) },
      userId: request.userId,
      firstName: request.firstName,
    });
    await this.groups.add(group);
    return { id: group.id, name: group.name };
  }

  /** Every Group that hasn't ended and where the User is a current Member. */
  async currentGroupsOf(userId: Id): Promise<CurrentGroup[]> {
    const groups = await this.groups.listForUser(userId);
    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      isPersonal: group.personalUserId !== null,
      members: group.members.map(currentMember),
      chats: group.chatLinks.map(({ channel, chatId }) => ({ channel, chatId })),
    }));
  }
}

function currentMember(member: Member): CurrentMember {
  const { id, name } = member;
  return member.userId === null
    ? { id, name, userId: null, untrackedMoneyId: member.untrackedMoneyId }
    : { id, name, userId: member.userId };
}
