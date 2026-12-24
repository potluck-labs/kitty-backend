import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Actor, type ActingIdentity, NoticeExempt } from '../../../http/actor.js';
import { SignUp } from '../../application/sign-up.js';

/** The body of `POST /v1/users`. The request check has held it to `CreateUserRequest`. */
interface CreateUserRequest {
  notice_version: number;
  first_name: string;
}

/** `POST /v1/users`: signs up the actor. It needs no User, because it creates one. */
@Controller('v1/users')
export class UsersController {
  constructor(private readonly signUp: SignUp) {}

  @Post()
  @HttpCode(201)
  @NoticeExempt()
  async create(
    @Actor() actor: ActingIdentity,
    @Body() body: CreateUserRequest,
  ): Promise<{ user_id: string; personal_group: { id: string; name: string } }> {
    const { userId, personalGroup } = await this.signUp.execute({
      channel: actor.channel,
      channelUserId: actor.channelUserId,
      username: actor.username,
      noticeVersion: body.notice_version,
      firstName: body.first_name,
    });
    return { user_id: userId, personal_group: personalGroup };
  }
}
