import { Inject, Injectable } from '@nestjs/common';
import { currentNotice, type PrivacyNotice } from '../domain/privacy-notice.js';
import { PRIVACY_NOTICES } from './privacy-notices.js';

/** Reads the notice in force, which the bot shows before sign-up. */
@Injectable()
export class GetPrivacyNotice {
  constructor(@Inject(PRIVACY_NOTICES) private readonly notices: readonly PrivacyNotice[]) {}

  execute(): PrivacyNotice {
    return currentNotice(this.notices);
  }
}
