import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { type Backend, startBackend } from '../support/backend.js';
import { issueLinkCode, type MadeGroup, newGroupIn } from '../support/groups.js';
import { overlapAtPause, overlapIssuing } from '../support/overlap.js';

const NOW = new Date('2026-12-27T09:00:00.000Z');
const ONE_HOUR_LATER = new Date('2026-12-27T10:00:00.000Z');

/** Link codes with the real database adapters, logged in as `kitty_app`. */
describe('Link codes against Postgres', () => {
  let backend: Backend;
  let groups: GroupRepository;
  let linkCodes: LinkCodeRepository;
  let now = NOW;

  beforeAll(async () => {
    backend = await startBackend({ clock: { now: () => now } });
    groups = backend.get(GROUP_REPOSITORY);
    linkCodes = backend.get(LINK_CODE_REPOSITORY);
  });

  afterEach(() => {
    now = NOW;
  });

  afterAll(async () => {
    await backend.stop();
  });

  function newGroup(): Promise<MadeGroup> {
    return newGroupIn(backend);
  }

  function issue(group: MadeGroup, repository?: LinkCodeRepository) {
    return issueLinkCode(backend, group, repository);
  }

  /** The Link code, read once its Group is held, as a use case that changes it does. */
  function find(code: string): Promise<LinkCode | undefined> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      await groups.lockByLinkCode(code);
      return linkCodes.find(code);
    });
  }

  /** Marks the code as used, without the chat that it would link. */
  function use(code: string): Promise<void> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      await groups.lockByLinkCode(code);
      const linkCode = await linkCodes.find(code);
      if (linkCode === undefined) throw new Error('There is no such Link code.');
      await linkCodes.save(usedLinkCode(linkCode, NOW));
    });
  }

  it('stores a new code, and finds it after it has expired too', async () => {
    const group = await newGroup();

    const { code } = await issue(group);

    now = new Date('2026-12-28T09:00:00.000Z');

    expect(await find(code)).toEqual({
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

    const [first, second] = await overlapIssuing(
      backend,
      (pausing) => issue(group, pausing),
      () => issue(group),
    );

    expect(await find(first.code)).toBeUndefined();
    expect(await find(second.code)).toMatchObject({ code: second.code });
  });

  it('finds nothing when the code is cancelled while it waits for the Group', async () => {
    const group = await newGroup();
    const { code: older } = await issue(group);

    const [newer, found] = await overlapIssuing(
      backend,
      (pausing) => issue(group, pausing),
      () => find(older),
    );

    expect(found).toBeUndefined();
    expect(await find(newer.code)).toMatchObject({ code: newer.code });
  });

  it('finds the Group of a code that is cancelled, used, or expired, and of no other text', async () => {
    const group = await newGroup();
    const { code: used } = await issue(group);
    await use(used);
    const { code: cancelled } = await issue(group);
    const { code: expired } = await issue(group);
    const inviteCode = await backend.get(GetInviteCode).execute(group);
    now = new Date('2026-12-28T09:00:00.000Z');
    const groupOf = (code: string) =>
      backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(() => groups.lockByLinkCode(code));

    for (const code of [used, cancelled, expired]) {
      expect(await groupOf(code)).toMatchObject({ id: group.groupId });
    }
    for (const code of [inviteCode, 'lisbon', 'lis\u0000bon']) {
      expect(await groupOf(code)).toBeUndefined();
    }
  });

  it('holds the Group of a code it found until the unit of work ends', async () => {
    const group = await newGroup();
    const { code: older } = await issue(group);

    const [stillThere, newer] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          await groups.lockByLinkCode(older);
          await pause();
          return linkCodes.find(older);
        }),
      () => issue(group),
    );

    expect(stillThere).toMatchObject({ code: older });
    expect(await find(newer.code)).toMatchObject({ code: newer.code });
  });
});
