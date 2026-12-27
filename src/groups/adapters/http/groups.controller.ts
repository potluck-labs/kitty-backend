import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { type ActingIdentity, ActingUser, Actor, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { NotBuilt } from '../../../shared/not-built.js';
import { CreateGroup } from '../../application/create-group.js';
import { GetGroup } from '../../application/get-group.js';
import { GetInviteCode } from '../../application/get-invite-code.js';
import type { GroupView } from '../../application/group-view.js';
import { RenameGroup } from '../../application/rename-group.js';

/** The body of `POST /v1/groups`. The request check has held it to one of its two forms. */
type CreateGroupRequest =
  | { name: string }
  /** From `/start@kitty_bot` in a chat with no link. */
  | { chat: { chat_id: string; title: string } };

/** The body of `PATCH /v1/groups/{group_id}`. The request check has held it to `NameRequest`. */
interface NameRequest {
  name: string;
}

/**
 * `/v1/groups`: makes a Group for the acting User, reads or renames one they are a Member of, and
 * reads its Invite code.
 */
@Controller('v1/groups')
export class GroupsController {
  constructor(
    private readonly createGroup: CreateGroup,
    private readonly getGroup: GetGroup,
    private readonly getInviteCode: GetInviteCode,
    private readonly renameGroup: RenameGroup,
  ) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(@ActingUser() userId: Id, @Body() body: CreateGroupRequest) {
    if ('chat' in body) throw new NotBuilt();
    const group = await this.createGroup.execute({ userId, name: body.name });
    // Only a chat's title can need the fallback name.
    return { ...groupBody(group), name_from_fallback: false };
  }

  @Get(':group_id')
  @NeedsUser()
  async get(@ActingUser() userId: Id, @Param('group_id') groupId: Id) {
    return groupBody(await this.getGroup.execute({ userId, groupId }));
  }

  @Patch(':group_id')
  @NeedsUser()
  async rename(
    @ActingUser() userId: Id,
    @Actor() actor: ActingIdentity,
    @Param('group_id') groupId: Id,
    @Body() body: NameRequest,
  ) {
    const { channel } = actor;
    return groupBody(await this.renameGroup.execute({ userId, channel, groupId, name: body.name }));
  }

  @Get(':group_id/invite-code')
  @NeedsUser()
  async inviteCode(@ActingUser() userId: Id, @Param('group_id') groupId: Id) {
    return { code: await this.getInviteCode.execute({ userId, groupId }) };
  }
}

/** The contract's `Group`. */
function groupBody(group: GroupView) {
  return {
    id: group.id,
    name: group.name,
    is_personal: group.isPersonal,
    owner_member_id: group.ownerMemberId,
    members: group.members.map((member) => ({
      id: member.id,
      name: member.name,
      is_placeholder: member.isPlaceholder,
    })),
    // `null` until a Group can be linked to a chat.
    chat: null,
  };
}
