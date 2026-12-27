import { Global, Module } from '@nestjs/common';
import { ChatsController } from './adapters/http/chats.controller.js';
import { GroupsController } from './adapters/http/groups.controller.js';
import { MembershipsController } from './adapters/http/memberships.controller.js';
import { KyselyGroupRepository } from './adapters/kysely-group-repository.js';
import { KyselyLinkCodeRepository } from './adapters/kysely-link-code-repository.js';
import { AddPlaceholderMember } from './application/add-placeholder-member.js';
import { CreateChatLinkCode } from './application/create-chat-link-code.js';
import { CreateGroup } from './application/create-group.js';
import { GroupsFrontDesk } from './application/front-desk.js';
import { GetChat } from './application/get-chat.js';
import { GetGroup } from './application/get-group.js';
import { GetInviteCode } from './application/get-invite-code.js';
import { GROUP_REPOSITORY } from './application/group-repository.js';
import { JoinGroup } from './application/join-group.js';
import { LinkChat } from './application/link-chat.js';
import { LINK_CODE_REPOSITORY } from './application/link-code-repository.js';
import { MigrateChat } from './application/migrate-chat.js';
import { RenameGroup } from './application/rename-group.js';
import { RenameMember } from './application/rename-member.js';
import { UnlinkChat } from './application/unlink-chat.js';

/**
 * The groups module (ADR 0007): Group, Member, Invite code, Link code, and Channel chat. Global,
 * so other modules reach its front desk without importing this module.
 */
@Global()
@Module({
  controllers: [ChatsController, GroupsController, MembershipsController],
  providers: [
    { provide: GROUP_REPOSITORY, useClass: KyselyGroupRepository },
    { provide: LINK_CODE_REPOSITORY, useClass: KyselyLinkCodeRepository },
    AddPlaceholderMember,
    CreateChatLinkCode,
    CreateGroup,
    GetChat,
    GetGroup,
    GetInviteCode,
    JoinGroup,
    LinkChat,
    MigrateChat,
    RenameGroup,
    RenameMember,
    UnlinkChat,
    GroupsFrontDesk,
  ],
  exports: [GroupsFrontDesk],
})
export class GroupsModule {}
