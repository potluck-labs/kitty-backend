import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetGroup } from '../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';

/** The outbox with the real database adapters, logged in as `kitty_app`. */
describe('the outbox against Postgres', () => {
  let backend: Backend;
  let nextChannelUserId = 9001;

  beforeAll(async () => {
    backend = await startBackend();
  });

  // Each test starts with every earlier Notification under a lease.
  beforeEach(async () => {
    while ((await lease()).length > 0);
  });

  afterAll(async () => {
    await backend.stop();
  });

  function lease(limit = 50) {
    return backend.get(LeaseNotifications).execute({ channel: 'telegram', limit });
  }

  async function signUp(): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    return userId;
  }

  /** A Group that a new User made. */
  async function newGroup() {
    const maker = await signUp();
    const { id: groupId } = await backend
      .get(CreateGroup)
      .execute({ userId: maker, name: 'Flat 3B' });
    const inviteCode = await backend.get(GetInviteCode).execute({ userId: maker, groupId });
    return { maker, groupId, inviteCode };
  }

  async function join(inviteCode: string) {
    const userId = await signUp();
    return backend
      .get(JoinGroup)
      .execute({ userId, channel: 'telegram', inviteCode, firstName: 'Ben', lastInitial: null });
  }

  it('gives two pulls at once different Notifications, and neither waits', async () => {
    const { maker, inviteCode } = await newGroup();
    // The second join also writes one to the first Member who joined.
    await join(inviteCode);
    await join(inviteCode);
    const leased = Promise.withResolvers<undefined>();
    const goOn = Promise.withResolvers<undefined>();

    // The first pull holds its rows, because its database transaction hasn't ended.
    const firstDone = backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const first = await lease(1);
      leased.resolve(undefined);
      await goOn.promise;
      return first;
    });
    await Promise.race([leased.promise, firstDone]);
    // It would never end if it waited for the first one.
    const second = await lease().finally(() => {
      goOn.resolve(undefined);
    });
    const first = await firstDone;

    expect(first).toMatchObject([{ recipient: { userId: maker } }]);
    expect(second).toHaveLength(2);
    expect(second.map(({ id }) => id)).not.toContain(first[0]?.id);
    expect(await lease()).toEqual([]);
  });

  it('leaves no Notification when the join fails', async () => {
    const { maker, groupId, inviteCode } = await newGroup();

    const failed = backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      await join(inviteCode);
      throw new Error('The join fails after it wrote the Notification.');
    });

    await expect(failed).rejects.toThrow('The join fails');
    expect(await lease()).toEqual([]);
    const { members } = await backend.get(GetGroup).execute({ userId: maker, groupId });
    expect(members).toHaveLength(1);
  });
});
