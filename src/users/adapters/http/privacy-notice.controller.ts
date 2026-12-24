import { Controller, Get } from '@nestjs/common';
import { NoticeExempt } from '../../../http/actor.js';
import { GetPrivacyNotice } from '../../application/get-privacy-notice.js';

/** `GET /v1/privacy-notice`: needs the API key but no `Kitty-Actor`. */
@Controller('v1/privacy-notice')
export class PrivacyNoticeController {
  constructor(private readonly getPrivacyNotice: GetPrivacyNotice) {}

  @Get()
  @NoticeExempt()
  get(): { version: number; markdown: string } {
    const { version, markdown } = this.getPrivacyNotice.execute();
    return { version, markdown };
  }
}
