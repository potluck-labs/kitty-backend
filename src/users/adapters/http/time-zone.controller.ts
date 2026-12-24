import { Body, Controller, HttpCode, Put } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { SetTimeZone } from '../../application/set-time-zone.js';

/** The body of `PUT /v1/me/time-zone`. The request check has held it to `SetTimeZoneRequest`. */
interface SetTimeZoneRequest {
  time_zone: string;
}

/** `PUT /v1/me/time-zone`: the acting User sets their time zone, from `/timezone`. */
@Controller('v1/me/time-zone')
export class TimeZoneController {
  constructor(private readonly setTimeZone: SetTimeZone) {}

  @Put()
  @HttpCode(204)
  @NeedsUser()
  async set(@ActingUser() userId: Id, @Body() body: SetTimeZoneRequest): Promise<void> {
    await this.setTimeZone.execute({ userId, timeZone: body.time_zone });
  }
}
