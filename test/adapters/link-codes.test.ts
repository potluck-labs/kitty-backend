import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateChatLinkCode } from '../../src/groups/application/create-chat-link-code.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  LINK_CODE_REPOSITORY,
  type LinkCodeRepository,
} from '../../src/groups/application/link-code-repository.js';
import { type LinkCode, usedLinkCode } from '../../src/groups/domain/link-code.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlapAtPause } from '../support/overlap.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');
const ONE_HOUR_LATER = new Date('2026-12-27T10:00:00.000Z');

/** Link codes with the real database adapters, logged in as `kitty_app`. */
describe('Link codes against Postgres', () => {
  let backend: Backend;
  let linkCodes: LinkCodeRepository;
  let nextChannelUserId = 9001;
  let now = NOW;

  beforeAll(async () => {
    backend = await startBackend({ clock: { now: () => now } });
    linkCodes = backend.get(LINK_CODE_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** A Group that a new User made. */
  async function newGroup() {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const { id: groupId } = await backend
      .get(CreateGroup)
      .execute({ userId, channel: 'telegram', name: 'Flat 3B' });
    return { userId, groupId };
  }

  function issue(
    { userId, groupId }: { userId: Id; groupId: Id },
    useCase = backend.get(CreateChatLinkCode),
  ) {
    return useCase.execute({ userId, channel: 'telegram', groupId });
  }

  /** The same as `issue`, but it runs `pause` before it saves the code. */
  function issuePausing(group: { userId: Id; groupId: Id }, pause: () => Promise<void>) {
    const pausing: LinkCodeRepository = {
      add: async (linkCode, at) => {
        await pause();
        await linkCodes.add(linkCode, at);
      },
      lock: (code) => linkCodes.lock(code),
      save: (linkCode) => linkCodes.save(linkCode),
    };
    const useCase = new CreateChatLinkCode(
      backend.get<GroupRepository>(GROUP_REPOSITORY),
      pausing,
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      { now: () => now },
      systemRandom,
    );
    return issue(group, useCase);
  }

  function find(code: string): Promise<LinkCode | undefined> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(() => linkCodes.lock(code));
  }

  /** Marks the code as used, without the chat that it would link. */
  function use(code: string): Promise<void> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const linkCode = await linkCodes.lock(code);
      if (linkCode === undefined) throw new Error('There is no such Link code.');
      await linkCodes.save(usedLinkCode(linkCode, NOW));
    });
  }

  it('stores a new code, and finds it after it has expired too', async () => {
    const group = await newGroup();

    const { code } = await issue(group);

    now = new Date('2026-12-28T09:00:00.000Z');
    const found = await find(code);
    now = NOW;
    expect(found).toEqual({
      code,
      groupId: group.groupId,
      expiresAt: ONE_HOUR_LATER,
      usedAt: null,
    });
  });

  it('no longer finds a code that a newer one cancelled, but leaves other Groups alone', async () => {
    const [group, other] = [await newGroup(), await newGroup()];
    const { code: others } = await issue(other);
    const { code: first } = await issue(group);

    const { code: second } = await issue(group);

    expect(await find(first)).toBeUndefined();
    expect(await find(second)).toMatchObject({ code: second });
    expect(await find(others)).toMatchObject({ code: others });
  });

  it('keeps a used code as used when a newer one is issued', async () => {
    const group = await newGroup();
    const { code: used } = await issue(group);
    await use(used);

    const { code: newer } = await issue(group);

    expect(await find(used)).toMatchObject({ code: used, usedAt: NOW });
    expect(await find(newer)).toMatchObject({ code: newer, usedAt: null });
  });

  it('leaves the other codes alone when one is used', async () => {
    const { code: used } = await issue(await newGroup());
    const { code: other } = await issue(await newGroup());

    await use(used);

    expect(await find(other)).toMatchObject({ usedAt: null });
  });

  it('finds nothing for an Invite code, or for text that is no code', async () => {
    const group = await newGroup();
    const inviteCode = await backend.get(GetInviteCode).execute(group);

    // Postgres refuses text with a NUL character.
    for (const code of [inviteCode, 'lisbon', 'lis\u0000bon']) {
      expect(await find(code)).toBeUndefined();
    }
  });

  it('leaves one code that works when two are issued at once', async () => {
    const group = await newGroup();

    const [first, second] = await overlapAtPause(
      backend,
      (pause) => issuePausing(group, pause),
      () => issue(group),
    );

    expect(await find(first.code)).toBeUndefined();
    expect(await find(second.code)).toMatchObject({ code: second.code });
  });

  it('finds nothing when the code is cancelled while it waits for the Group', async () => {
    const group = await newGroup();
    const { code: older } = await issue(group);

    const [newer, found] = await overlapAtPause(
      backend,
      (pause) => issuePausing(group, pause),
      () => find(older),
    );

    expect(found).toBeUndefined();
    expect(await find(newer.code)).toMatchObject({ code: newer.code });
  });

  it('holds the Group of a code it found until the unit of work ends', async () => {
    const group = await newGroup();
    const { code: older } = await issue(group);

    const [stillThere, newer] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          await linkCodes.lock(older);
          await pause();
          return linkCodes.lock(older);
        }),
      () => issue(group),
    );

    expect(stillThere).toMatchObject({ code: older });
    expect(await find(newer.code)).toMatchObject({ code: newer.code });
  });
});
