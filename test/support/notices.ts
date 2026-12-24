import type { INestApplication } from '@nestjs/common';
import { PRIVACY_NOTICES } from '../../src/users/application/privacy-notices.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';

/**
 * Runs the work while notice version 2 is in force, as after a release that ships it. So a User
 * who accepted version 1 is on an older notice. Version 1 is back in force after it.
 */
export async function withNoticeVersion2<T>(
  app: INestApplication,
  work: () => Promise<T>,
): Promise<T> {
  const notices = app.get<PrivacyNotice[]>(PRIVACY_NOTICES, { strict: false });
  notices.push({ version: 2, markdown: 'Version 2' });
  try {
    return await work();
  } finally {
    notices.pop();
  }
}
