import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { type ActingIdentity, ActingUser, Actor, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { GetChat } from '../../application/get-chat.js';
import { LinkChat } from '../../application/link-chat.js';
import { storableText } from './storable-text.js';

/** The body of `POST /v1/chats`. The request check has held it to `LinkChatRequest`. */
interface LinkChatRequest {
  link_code: string;
  chat_id: string;
  title: string;
}

/** `/v1/chats`: the Channel's chats that Groups are linked to. */
@Controller('v1/chats')
export class ChatsController {
  constructor(
    private readonly getChat: GetChat,
    private readonly linkChat: LinkChat,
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
}
