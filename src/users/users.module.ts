import { Module } from '@nestjs/common';
import { PrivacyNoticeController } from './adapters/http/privacy-notice.controller.js';
import { readPrivacyNotices } from './adapters/privacy-notice-files.js';
import { GetPrivacyNotice, PRIVACY_NOTICES } from './application/get-privacy-notice.js';

/** The users module: User, Channel identity, Account, and the privacy notice (ADR 0007). */
@Module({
  controllers: [PrivacyNoticeController],
  providers: [
    // Read once at startup, so a missing or misnamed notice file stops the backend from starting.
    { provide: PRIVACY_NOTICES, useFactory: () => readPrivacyNotices() },
    GetPrivacyNotice,
  ],
})
export class UsersModule {}
