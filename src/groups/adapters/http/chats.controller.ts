import { Controller, Get, Param } from '@nestjs/common';
import { type ActingIdentity, Actor, NeedsUser } from '../../../http/actor.js';
import { GetChat } from '../../application/get-chat.js';

/** `/v1/chats`: the Channel's chats that Groups are linked to. */
@Controller('v1/chats')
export class ChatsController {
  constructor(private readonly getChat: GetChat) {}

  @Get(':chat_id')
  @NeedsUser()
  async get(@Actor() actor: ActingIdentity, @Param('chat_id') chatId: string) {
    const group = await this.getChat.execute({ channel: actor.channel, chatId });
    return { chat_id: chatId, group };
  }
}
