import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { type ActingIdentity, ActingUser, Actor, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { JoinGroup } from '../../application/join-group.js';

/** The body of `POST /v1/memberships`. The request check has held it to `JoinGroupRequest`. */
interface JoinGroupRequest {
  invite_code: string;
  first_name: string;
  last_initial: string | null;
}

/** `/v1/memberships`: makes the acting User a Member of a Group. */
@Controller('v1/memberships')
export class MembershipsController {
  constructor(private readonly joinGroup: JoinGroup) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async join(
    @ActingUser() userId: Id,
    @Actor() actor: ActingIdentity,
    @Body() body: JoinGroupRequest,
  ) {
    const { group, member, warnings } = await this.joinGroup.execute({
      userId,
      channel: actor.channel,
      inviteCode: body.invite_code,
      firstName: body.first_name,
      lastInitial: body.last_initial,
    });
    // `claimed` is `true` only with a Claim code, and Kitty issues none yet.
    return { group, member, claimed: false, warnings };
  }
}
