import { Global, Module } from '@nestjs/common';
import { GroupsController } from './adapters/http/groups.controller.js';
import { KyselyGroupRepository } from './adapters/kysely-group-repository.js';
import { CreateGroup } from './application/create-group.js';
import { GroupsFrontDesk } from './application/front-desk.js';
import { GetGroup } from './application/get-group.js';
import { GROUP_REPOSITORY } from './application/group-repository.js';

/**
 * The groups module (ADR 0007): Group, Member, Invite code, and Channel chat. Global, so other
 * modules reach its front desk without importing this module.
 */
@Global()
@Module({
  controllers: [GroupsController],
  providers: [
    { provide: GROUP_REPOSITORY, useClass: KyselyGroupRepository },
    CreateGroup,
    GetGroup,
    GroupsFrontDesk,
  ],
  exports: [GroupsFrontDesk],
})
export class GroupsModule {}
