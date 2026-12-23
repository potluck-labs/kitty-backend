import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { AcceptNotice } from '../../application/accept-notice.js';

/** The body of `POST /v1/me/notice-acceptances`. The request check has held it to `AcceptNoticeRequest`. */
interface AcceptNoticeRequest {
  version: number;
}

/**
 * `POST /v1/me/notice-acceptances`: the acting User accepts the privacy notice in force. The bot
 * calls it after `403 notice_not_accepted`, so when milestone 2 adds that check, this route and
 * `GET /v1/privacy-notice` must be exempt from it.
 */
@Controller('v1/me/notice-acceptances')
export class NoticeAcceptancesController {
  constructor(private readonly acceptNotice: AcceptNotice) {}

  @Post()
  @HttpCode(204)
  @NeedsUser()
  async accept(@ActingUser() userId: Id, @Body() body: AcceptNoticeRequest): Promise<void> {
    await this.acceptNotice.execute({ userId, version: body.version });
  }
}
