import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  type ActingIdentity,
  ActingUser,
  ActingUserOrNull,
  Actor,
  NeedsUser,
  NeedsUserIfActor,
} from '../../../http/actor.js';
import { channelOf } from '../../../http/api-key.js';
import type { Id } from '../../../shared/ids.js';
import { GetChat } from '../../application/get-chat.js';
import { LinkChat } from '../../application/link-chat.js';
import { MigrateChat } from '../../application/migrate-chat.js';
import { UnlinkChat } from '../../application/unlink-chat.js';
import { storableText } from './storable-text.js';

/** The body of `POST /v1/chats`. The request check has held it to `LinkChatRequest`. */
interface LinkChatRequest {
  link_code: string;
  chat_id: string;
  title: string;
}

/** The body of `PUT /v1/chats/{chat_id}`. The request check has held it to `MigrateChatRequest`. */
interface MigrateChatRequest {
  new_chat_id: string;
}

/** `/v1/chats`: the Channel's chats that Groups are linked to. */
@Controller('v1/chats')
export class ChatsController {
  constructor(
    private readonly getChat: GetChat,
    private readonly linkChat: LinkChat,
    private readonly migrateChat: MigrateChat,
    private readonly unlinkChat: UnlinkChat,
  ) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async link(
    @ActingUser() userId: Id,
    @Actor() actor: ActingIdentity,
    @Body() body: LinkChatRequest,
  ) {
    const group = await this.linkChat.execute({
      userId,
      channel: actor.channel,
      linkCode: body.link_code,
      chatId: storableText('/chat_id', body.chat_id),
      title: storableText('/title', body.title),
    });
    return { chat_id: body.chat_id, group };
  }

  @Get(':chat_id')
  @NeedsUser()
  async get(@Actor() actor: ActingIdentity, @Param('chat_id') chatId: string) {
    const group = await this.getChat.execute({ channel: actor.channel, chatId });
    return { chat_id: chatId, group };
  }

  /** A Channel call, with the API key but no `Kitty-Actor`. */
  @Put(':chat_id')
  async migrate(
    @Req() request: Request,
    @Param('chat_id') chatId: string,
    @Body() { new_chat_id: newChatId }: MigrateChatRequest,
  ) {
    const group = await this.migrateChat.execute({
      channel: channelOf(request),
      chatId,
      newChatId: storableText('/new_chat_id', newChatId),
    });
    return { chat_id: newChatId, group };
  }

  /** For a Member with `Kitty-Actor`, or a Channel call without it. */
  @Delete(':chat_id')
  @HttpCode(204)
  @NeedsUserIfActor()
  async unlink(
    @ActingUserOrNull() userId: Id | null,
    @Req() request: Request,
    @Param('chat_id') chatId: string,
  ): Promise<void> {
    await this.unlinkChat.execute({ userId, channel: channelOf(request), chatId });
  }
}
