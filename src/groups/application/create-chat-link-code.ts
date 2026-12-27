import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { groupOfMember } from '../domain/group.js';
import { type LinkCode, newLinkCode } from '../domain/link-code.js';
import { GROUP_REPOSITORY, type GroupRepository } from './group-repository.js';
import { LINK_CODE_REPOSITORY, type LinkCodeRepository } from './link-code-repository.js';

export interface CreateChatLinkCodeRequest {
  /** Any current Member of the Group. */
  userId: Id;
  /** The Channel that asks. A Group that has a chat there gets no code. The code has no Channel. */
  channel: Channel;
  groupId: Id;
}

/** Issues a Link code for a Group to one of its current Members. Cancels the one before it. */
@Injectable()
export class CreateChatLinkCode {
  constructor(
    @Inject(GROUP_REPOSITORY) private readonly groups: GroupRepository,
    @Inject(LINK_CODE_REPOSITORY) private readonly linkCodes: LinkCodeRepository,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({
    userId,
    channel,
    groupId,
  }: CreateChatLinkCodeRequest): Promise<Pick<LinkCode, 'code' | 'expiresAt'>> {
    return this.unitOfWork.allOrNothing(async () => {
      const group = groupOfMember(await this.groups.lockById(groupId), userId);
      const now = this.clock.now();
      const linkCode = newLinkCode({ group, channel, now, random: this.random });
      await this.linkCodes.add(linkCode, now);
      return linkCode;
    });
  }
}
