import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { LedgerFrontDesk } from '../../ledger/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { ValidationFailed } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { isCurrentNotice, type PrivacyNotice } from '../domain/privacy-notice.js';
import { AlreadyRegistered, newUser } from '../domain/user.js';
import { PRIVACY_NOTICES } from './privacy-notices.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface SignUpRequest {
  channel: Channel;
  /** The Channel's own id of the person signing up, such as a Telegram user id. */
  channelUserId: string;
  /** The username as the Channel sent it, or undefined when the person has none. */
  username: string | undefined;
  /** The notice version the person was shown and agreed to. */
  noticeVersion: number;
  /** The person's first name in the Channel. It names their Member and isn't kept. */
  firstName: string;
}

export interface SignedUp {
  userId: Id;
  personalGroup: { id: Id; name: string };
}

/**
 * Signs a person up: creates their User, Channel identity, accepted notice record, Personal
 * Group with its default Categories, and Untracked money, all or nothing.
 */
@Injectable()
export class SignUp {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly groups: GroupsFrontDesk,
    private readonly ledger: LedgerFrontDesk,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(PRIVACY_NOTICES) private readonly notices: readonly PrivacyNotice[],
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  async execute(request: SignUpRequest): Promise<SignedUp> {
    if (
      (await this.users.idOfChannelIdentity(request.channel, request.channelUserId)) !== undefined
    ) {
      throw new AlreadyRegistered();
    }
    if (!isCurrentNotice(this.notices, request.noticeVersion)) {
      throw new ValidationFailed([{ field: 'notice_version', code: 'notice_version_outdated' }]);
    }

    const user = newUser({
      ids: {
        user: this.newId(),
        channelIdentity: this.newId(),
        untrackedMoney: this.newId(),
        personalGroup: this.newId(),
      },
      channel: request.channel,
      channelUserId: request.channelUserId,
      username: request.username,
      noticeVersion: request.noticeVersion,
      acceptedAt: this.clock.now(),
    });

    // Two sign-ups at once can both pass the check above. The second one's save then throws
    // `AlreadyRegistered`, and nothing of it stays.
    return this.unitOfWork.allOrNothing(async () => {
      // The User comes first, because the Group and its Member name them.
      await this.users.add(user);
      const personalGroup = await this.groups.createPersonalGroup({
        groupId: user.personalGroupId,
        userId: user.id,
        firstName: request.firstName,
      });
      await this.ledger.createDefaultCategories(personalGroup.id);
      return { userId: user.id, personalGroup };
    });
  }

  private newId(): Id {
    return newId(this.clock, this.random);
  }
}
