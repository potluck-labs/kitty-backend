import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { type ActingIdentity, ActingUser, Actor, NeedsUser } from '../../../http/actor.js';
import { InvalidRequest } from '../../../http/problems.js';
import type { Id } from '../../../shared/ids.js';
import { canBeStoredAsSent } from '../../../shared/stored-text.js';
import { CreateChatLinkCode } from '../../application/create-chat-link-code.js';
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
 * `/v1/groups`: makes a Group for the acting User, reads or renames one they are a Member of, reads
 * its Invite code, and issues Link codes for it.
 */
@Controller('v1/groups')
export class GroupsController {
  constructor(
    private readonly createGroup: CreateGroup,
    private readonly getGroup: GetGroup,
    private readonly getInviteCode: GetInviteCode,
    private readonly renameGroup: RenameGroup,
    private readonly createChatLinkCode: CreateChatLinkCode,
  ) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(
    @ActingUser() userId: Id,
    @Actor() actor: ActingIdentity,
    @Body() body: CreateGroupRequest,
  ) {
    const from =
      'chat' in body
        ? { chat: { chatId: storableChatId(body.chat.chat_id), title: body.chat.title } }
        : { name: body.name };
    const group = await this.createGroup.execute({ userId, channel: actor.channel, ...from });
    return { ...groupBody(group), name_from_fallback: group.nameFromFallback };
  }

  @Get(':group_id')
  @NeedsUser()
  async get(
    @ActingUser() userId: Id,
    @Actor() actor: ActingIdentity,
    @Param('group_id') groupId: Id,
  ) {
    return groupBody(await this.getGroup.execute({ userId, groupId, channel: actor.channel }));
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

  @Post(':group_id/chat-link-codes')
  @HttpCode(201)
  @NeedsUser()
  async chatLinkCode(
    @ActingUser() userId: Id,
    @Actor() actor: ActingIdentity,
    @Param('group_id') groupId: Id,
  ) {
    const { code, expiresAt } = await this.createChatLinkCode.execute({
      userId,
      channel: actor.channel,
      groupId,
    });
    return { code, expires_at: expiresAt.toISOString() };
  }
}

/**
 * The chat id as sent. The schema can't say that Postgres refuses some text, and the contract has
 * no code for it. Only a broken Channel sends such an id.
 */
function storableChatId(chatId: string): string {
  if (!canBeStoredAsSent(chatId)) {
    throw new InvalidRequest('/chat/chat_id holds a NUL character or half of a surrogate pair.');
  }
  return chatId;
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
    chat: group.chat === null ? null : { chat_id: group.chat.chatId, title: group.chat.title },
  };
}
