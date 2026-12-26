import { Controller, Get } from '@nestjs/common';
import { ActingUser, type ActingIdentity, Actor, NeedsUser } from '../../../http/actor.js';
import type { Id } from '../../../shared/ids.js';
import { type Directory, GetDirectory } from '../../application/get-directory.js';

/** `GET /v1/me/directory`: everything the acting User can name, for the bot's resolver. */
@Controller('v1/me/directory')
export class DirectoryController {
  constructor(private readonly getDirectory: GetDirectory) {}

  @Get()
  @NeedsUser()
  async get(@ActingUser() userId: Id, @Actor() actor: ActingIdentity) {
    const directory = await this.getDirectory.execute({ userId, channel: actor.channel });
    return directoryBody(directory);
  }
}

/** The contract's `Directory`. */
function directoryBody(directory: Directory) {
  return {
    user_id: directory.userId,
    time_zone: directory.timeZone,
    groups: directory.groups.map((group) => ({
      id: group.id,
      name: group.name,
      is_personal: group.isPersonal,
      has_chat: group.hasChat,
      members: group.members.map((member) => ({
        id: member.id,
        name: member.name,
        username: member.username,
        is_me: member.isMe,
        is_placeholder: member.isPlaceholder,
      })),
      categories: group.categories,
    })),
    accounts: directory.accounts.map((account) => ({
      id: account.id,
      name: account.name,
      is_default: account.isDefault,
      is_untracked: account.isUntracked,
      is_closed: account.isClosed,
    })),
  };
}
