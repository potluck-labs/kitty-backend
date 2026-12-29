import { AddPlaceholderMember } from '../../src/groups/application/add-placeholder-member.js';
import { CreateChatLinkCode } from '../../src/groups/application/create-chat-link-code.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import {
  LINK_CODE_REPOSITORY,
  type LinkCodeRepository,
} from '../../src/groups/application/link-code-repository.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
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

/**
 * A Group that the first User made and the others joined, with the Placeholder Member Dad, made
 * by the use cases of the real endpoints.
 *
 * @param get The provider the backend uses for a class or token.
 * @returns The Group, its Category Groceries, and Dad.
 */
export async function groupWithDad(
  get: Backend['get'],
  [maker, ...joiners]: [Id, ...{ userId: Id; firstName: string }[]],
): Promise<{ groupId: Id; categoryId: Id; dad: Id; memberOf: (userId: Id) => Id }> {
  const { id: groupId } = await get(CreateGroup).execute({
    userId: maker,
    channel: 'telegram',
    name: 'Trip',
  });
  const inviteCode = await get(GetInviteCode).execute({ userId: maker, groupId });
  for (const joiner of joiners) {
    await get(JoinGroup).execute({
      ...joiner,
      channel: 'telegram',
      inviteCode,
      lastInitial: null,
    });
  }
  const { id: dad } = await get(AddPlaceholderMember).execute({
    userId: maker,
    groupId,
    name: 'Dad',
  });
  const groups = await get(GroupsFrontDesk).currentGroupsOf(maker);
  const members = groups.find(({ id }) => id === groupId)?.members ?? [];
  const categories = await get(LedgerFrontDesk).categoriesOf(groupId);
  return {
    groupId,
    categoryId: categories.find(({ name }) => name === 'Groceries')?.id ?? '',
    dad,
    memberOf: (userId) => members.find((member) => member.userId === userId)?.id ?? '',
  };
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
