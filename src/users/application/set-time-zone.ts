import { Inject, Injectable } from '@nestjs/common';
import type { Id } from '../../shared/ids.js';
import { ValidationFailed } from '../../shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { isTimeZoneName } from '../domain/time-zone.js';
import { changeTimeZone } from '../domain/user.js';
import { findActingUser } from './acting-user.js';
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

  async execute(request: SetTimeZoneRequest): Promise<void> {
    if (!isTimeZoneName(request.timeZone)) {
      throw new ValidationFailed([{ field: 'time_zone', code: 'time_zone_unknown' }]);
    }
    const user = await findActingUser(this.users, request.userId);

    const changed = changeTimeZone(user, request.timeZone);
    await this.unitOfWork.allOrNothing(() => this.users.save(changed));
  }
}
