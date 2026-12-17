import { Global, Module } from '@nestjs/common';
import { KyselyGroupRepository } from './adapters/kysely-group-repository.js';
import { GroupsFrontDesk } from './application/front-desk.js';
import { GROUP_REPOSITORY } from './application/group-repository.js';

/**
 * The groups module (ADR 0007): Group, Member, Invite code, and Channel chat. Global, so other
 * modules reach its front desk without importing this module.
 */
@Global()
@Module({
  providers: [{ provide: GROUP_REPOSITORY, useClass: KyselyGroupRepository }, GroupsFrontDesk],
  exports: [GroupsFrontDesk],
})
export class GroupsModule {}
