import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetGroup } from '../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import {
  NOTIFICATION_OUTBOX,
  type NotificationOutbox,
} from '../../src/notifications/application/notification-outbox.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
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
      .execute({ userId: maker, channel: 'telegram', name: 'Flat 3B' });
    const inviteCode = await backend.get(GetInviteCode).execute({ userId: maker, groupId });
    return { maker, groupId, inviteCode };
  }

  async function join(inviteCode: string, useCase = backend.get(JoinGroup)) {
    const userId = await signUp();
    return useCase.execute({
      userId,
      channel: 'telegram',
      inviteCode,
      firstName: 'Ben',
      lastInitial: null,
    });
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
    const outbox = backend.get<NotificationOutbox>(NOTIFICATION_OUTBOX);
    // Fails only once the Notification is written, so nothing but the unit of work can undo it.
    const failingOutbox: NotificationOutbox = {
      add: async (notifications) => {
        await outbox.add(notifications);
        throw new Error('The join fails.');
      },
      lease: (request) => outbox.lease(request),
    };
    const failingJoin = new JoinGroup(
      backend.get<GroupRepository>(GROUP_REPOSITORY),
      backend.get(UsersFrontDesk),
      new NotificationsFrontDesk(failingOutbox, systemClock, systemRandom),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    );

    await expect(join(inviteCode, failingJoin)).rejects.toThrow('The join fails.');

    expect(await lease()).toEqual([]);
    const { members } = await backend
      .get(GetGroup)
      .execute({ userId: maker, groupId, channel: 'telegram' });
    expect(members).toHaveLength(1);
  });
});
