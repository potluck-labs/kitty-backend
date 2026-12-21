import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { ValidationFailed } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { isCurrentNotice, type PrivacyNotice } from '../domain/privacy-notice.js';
import { acceptNotice } from '../domain/user.js';
import { PRIVACY_NOTICES } from './privacy-notices.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface AcceptNoticeRequest {
  userId: Id;
  /** The notice version the User was shown and agreed to. */
  version: number;
}

/** A User accepts the privacy notice in force, such as a newer one than they signed up with. */
@Injectable()
export class AcceptNotice {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(PRIVACY_NOTICES) private readonly notices: readonly PrivacyNotice[],
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  async execute(request: AcceptNoticeRequest): Promise<void> {
    if (!isCurrentNotice(this.notices, request.version)) {
      throw new ValidationFailed([{ field: 'version', code: 'notice_version_outdated' }]);
    }
    const user = await this.users.findById(request.userId);
    // The HTTP edge found this User a moment ago, and nothing deletes Users yet.
    if (user === undefined) throw new Error('The acting User does not exist.');

    const accepted = acceptNotice(user, request.version, this.clock.now());
    await this.unitOfWork.allOrNothing(() => this.users.save(accepted));
  }
}
