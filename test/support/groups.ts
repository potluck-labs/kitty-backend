import { CreateChatLinkCode } from '../../src/groups/application/create-chat-link-code.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  LINK_CODE_REPOSITORY,
  type LinkCodeRepository,
} from '../../src/groups/application/link-code-repository.js';
import { CLOCK, type Clock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from './actors.js';
import type { Backend } from './backend.js';

/** A Group with no chat, and its maker, who is its only Member. */
export interface MadeGroup {
  userId: Id;
  groupId: Id;
}

/** A Group that a new User made, for adapter tests. */
export async function newGroupIn(backend: Backend): Promise<MadeGroup> {
  const { userId } = await backend.get(SignUp).execute({
    channel: 'telegram',
    channelUserId: newActor(),
    username: undefined,
    noticeVersion: 1,
    firstName: 'Ana',
  });
  const { id: groupId } = await backend
    .get(CreateGroup)
    .execute({ userId, channel: 'telegram', name: 'Flat 3B' });
  return { userId, groupId };
}

/** Issues a Link code as the maker, on this repository when one is given. */
export function issueLinkCode(
  backend: Backend,
  { userId, groupId }: MadeGroup,
  linkCodes = backend.get<LinkCodeRepository>(LINK_CODE_REPOSITORY),
) {
  return new CreateChatLinkCode(
    backend.get<GroupRepository>(GROUP_REPOSITORY),
    linkCodes,
    backend.get<UnitOfWork>(UNIT_OF_WORK),
    backend.get<Clock>(CLOCK),
    systemRandom,
  ).execute({ userId, channel: 'telegram', groupId });
}
