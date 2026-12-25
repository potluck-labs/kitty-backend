import { Global, Module } from '@nestjs/common';
import { AccountsController } from './adapters/http/accounts.controller.js';
import { DefaultAccountController } from './adapters/http/default-account.controller.js';
import { DirectoryController } from './adapters/http/directory.controller.js';
import { NoticeAcceptancesController } from './adapters/http/notice-acceptances.controller.js';
import { UsersController } from './adapters/http/users.controller.js';
import { PrivacyNoticeController } from './adapters/http/privacy-notice.controller.js';
import { TimeZoneController } from './adapters/http/time-zone.controller.js';
import { KyselyUserRepository } from './adapters/kysely-user-repository.js';
import { readPrivacyNotices } from './adapters/privacy-notice-files.js';
import { AcceptNotice } from './application/accept-notice.js';
import { AddAccount } from './application/add-account.js';
import { CloseAccount } from './application/close-account.js';
import { DeleteAccount } from './application/delete-account.js';
import { UsersFrontDesk } from './application/front-desk.js';
import { GetDirectory } from './application/get-directory.js';
import { GetPrivacyNotice } from './application/get-privacy-notice.js';
import { KeepUsername } from './application/keep-username.js';
import { ListAccounts } from './application/list-accounts.js';
import { PRIVACY_NOTICES } from './application/privacy-notices.js';
import { ReopenAccount } from './application/reopen-account.js';
import { SetDefaultAccount } from './application/set-default-account.js';
import { SetTimeZone } from './application/set-time-zone.js';
import { SignUp } from './application/sign-up.js';
import { UpdateAccount } from './application/update-account.js';
import { USER_REPOSITORY } from './application/user-repository.js';

/**
 * The users module (ADR 0007): User, Channel identity, Account, and Default Account. The privacy
 * notice lives here too, because a User accepts it at sign-up. Global, so the HTTP edge and the
 * other modules reach its front desk without importing this module.
 */
@Global()
@Module({
  controllers: [
    AccountsController,
    DefaultAccountController,
    DirectoryController,
    NoticeAcceptancesController,
    PrivacyNoticeController,
    TimeZoneController,
    UsersController,
  ],
  providers: [
    // Read once at startup, so a missing or misnamed notice file stops the backend from starting.
    { provide: PRIVACY_NOTICES, useFactory: () => readPrivacyNotices() },
    { provide: USER_REPOSITORY, useClass: KyselyUserRepository },
    AcceptNotice,
    AddAccount,
    CloseAccount,
    DeleteAccount,
    GetDirectory,
    GetPrivacyNotice,
    KeepUsername,
    ListAccounts,
    ReopenAccount,
    SetDefaultAccount,
    SetTimeZone,
    SignUp,
    UpdateAccount,
    UsersFrontDesk,
  ],
  exports: [UsersFrontDesk],
})
export class UsersModule {}
