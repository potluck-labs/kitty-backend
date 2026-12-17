import { Module } from '@nestjs/common';
import { PrivacyNoticeController } from './adapters/http/privacy-notice.controller.js';
import { readPrivacyNotices } from './adapters/privacy-notice-files.js';
import { GetPrivacyNotice, PRIVACY_NOTICES } from './application/get-privacy-notice.js';

/**
 * The users module (ADR 0007): User, Channel identity, Account, and Default Account. The privacy
 * notice lives here too, because a User accepts it at sign-up.
 */
@Module({
  controllers: [PrivacyNoticeController],
  providers: [
    // Read once at startup, so a missing or misnamed notice file stops the backend from starting.
    { provide: PRIVACY_NOTICES, useFactory: () => readPrivacyNotices() },
    GetPrivacyNotice,
  ],
})
export class UsersModule {}
