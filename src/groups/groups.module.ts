import { Global, Module } from '@nestjs/common';
import { ChatsController } from './adapters/http/chats.controller.js';
import { GroupsController } from './adapters/http/groups.controller.js';
import { MembershipsController } from './adapters/http/memberships.controller.js';
import { KyselyGroupRepository } from './adapters/kysely-group-repository.js';
import { CreateGroup } from './application/create-group.js';
import { GroupsFrontDesk } from './application/front-desk.js';
import { GetChat } from './application/get-chat.js';
import { GetGroup } from './application/get-group.js';
import { GetInviteCode } from './application/get-invite-code.js';
import { GROUP_REPOSITORY } from './application/group-repository.js';
import { JoinGroup } from './application/join-group.js';
import { RenameGroup } from './application/rename-group.js';

/**
 * The groups module (ADR 0007): Group, Member, Invite code, and Channel chat. Global, so other
 * modules reach its front desk without importing this module.
 */
@Global()
@Module({
  controllers: [ChatsController, GroupsController, MembershipsController],
  providers: [
    { provide: GROUP_REPOSITORY, useClass: KyselyGroupRepository },
    CreateGroup,
    GetChat,
    GetGroup,
    GetInviteCode,
    JoinGroup,
    RenameGroup,
    GroupsFrontDesk,
  ],
  exports: [GroupsFrontDesk],
})
export class GroupsModule {}
