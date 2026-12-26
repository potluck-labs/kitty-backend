import { Inject, Injectable } from '@nestjs/common';
import type { Id } from '../../shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { changeTimeZone } from '../domain/user.js';
import { lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface SetTimeZoneRequest {
  userId: Id;
  /** The time zone name as the User sent it. */
  timeZone: string;
}

/**
 * A User sets their time zone. Only revisions written after it use the new zone, because a
 * Transaction date is stored and never computed again (ADR 0014).
 */
@Injectable()
export class SetTimeZone {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  execute({ userId, timeZone }: SetTimeZoneRequest): Promise<void> {
    return this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      await this.users.save(changeTimeZone(user, timeZone));
    });
  }
}
