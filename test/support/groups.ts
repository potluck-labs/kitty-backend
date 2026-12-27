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
import type { PlaceholderMember } from '../../src/groups/domain/group.js';
import { CLOCK, type Clock } from '../../src/shared/clock.js';
import { type Id, newId } from '../../src/shared/ids.js';
import { matchKey } from '../../src/shared/match-key.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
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

/** Adds a Placeholder Member with its Untracked money to the Group. The caller picks a free name. */
export function addPlaceholderMember(
  backend: Backend,
  { groupId, name = 'Dad' }: { groupId: Id; name?: string },
): Promise<PlaceholderMember> {
  const groups = backend.get<GroupRepository>(GROUP_REPOSITORY);
  const id = () => newId(backend.get<Clock>(CLOCK), systemRandom);
  return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
    const group = await groups.lockById(groupId);
    if (group === undefined) throw new Error('There is no such Group.');
    const member = {
      id: id(),
      userId: null,
      untrackedMoneyId: id(),
      name,
      nameKey: matchKey(name),
    };
    await groups.save({ ...group, members: [...group.members, member] });
    await backend
      .get(UsersFrontDesk)
      .addPlaceholderUntrackedMoney({ memberId: member.id, accountId: member.untrackedMoneyId });
    return member;
  });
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
