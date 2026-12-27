import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { newPersonalGroup } from '../domain/group.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';

/** A Group with its current Members, as other modules see it. */
export interface CurrentGroup {
  id: Id;
  name: string;
  isPersonal: boolean;
  /** Only a Placeholder Member has a `null` User. */
  members: { id: Id; userId: Id | null; name: string }[];
  /** The Channels in which a chat is linked to it. */
  chatChannels: Channel[];
}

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
      members: group.members.map((member) => ({
        id: member.id,
        userId: member.userId,
        name: member.name,
      })),
      chatChannels: group.chatLinks.map((link) => link.channel),
    }));
  }
}
