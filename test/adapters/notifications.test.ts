import type { Kysely } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetGroup } from '../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { NotificationCleanup } from '../../src/notifications/adapters/notification-cleanup.js';
import { AckNotifications } from '../../src/notifications/application/ack-notifications.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import {
  NOTIFICATION_OUTBOX,
  type NotificationOutbox,
} from '../../src/notifications/application/notification-outbox.js';
import { RenewNotificationLeases } from '../../src/notifications/application/renew-notification-leases.js';
import type { Ack } from '../../src/notifications/domain/notification.js';
import { systemClock } from '../../src/shared/clock.js';
import { type Id, newId } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlapAtPause } from '../support/overlap.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** The outbox with the real database adapters, logged in as `kitty_app`. */
describe('the outbox against Postgres', () => {
  let backend: Backend;
  let nextChannelUserId = 9001;
  /** What the backend's clock says, for a test that sets it. Undefined for the real time. */
  let now: Date | undefined;

  beforeAll(async () => {
    backend = await startBackend({ clock: { now: () => now ?? systemClock.now() } });
  });

  // Each test starts with every earlier Notification under a lease.
  beforeEach(async () => {
    while ((await lease()).length > 0);
  });

  afterEach(() => {
    now = undefined;
  });

  afterAll(async () => {
    await backend.stop();
  });

  function lease(limit = 50) {
    return backend.get(LeaseNotifications).execute({ channel: 'telegram', limit });
  }

  function ack(...acks: Ack[]) {
    return backend.get(AckNotifications).execute({ channel: 'telegram', acks });
  }

  function renew(...ids: Id[]) {
    return backend.get(RenewNotificationLeases).execute({ channel: 'telegram', ids });
  }

  /** Two Notifications, both leased. */
  async function twoLeased(): Promise<[Id, Id]> {
    const { inviteCode } = await newGroup();
    await join(inviteCode);
    const [first] = await lease();
    await join((await newGroup()).inviteCode);
    const [second] = await lease();
    if (first === undefined || second === undefined) throw new Error('Two joins write two.');
    return [first.id, second.id];
  }

  /**
   * The acks of these Notifications as they are stored, which no use case reads, in the order of
   * `ids`. Without the deleted ones.
   */
  async function storedAcks(ids: readonly Id[]) {
    const rows = await backend
      .get<Kysely<Database>>(DATABASE)
      .selectFrom('notifications')
      .select(['id', 'acked_at', 'ack_result'])
      .where('id', 'in', ids)
      .execute();
    return ids.flatMap((id) => rows.filter((row) => row.id === id));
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

  it('leases to the chat what a join in a Group with a chat writes, and nothing to the maker', async () => {
    const maker = await signUp();
    const { id: groupId } = await backend.get(CreateGroup).execute({
      userId: maker,
      channel: 'telegram',
      chat: { chatId: '-1001', title: 'Flat 3B' },
    });
    await join(await backend.get(GetInviteCode).execute({ userId: maker, groupId }));

    const leased = await lease();

    expect(leased.map(({ recipient }) => recipient)).toEqual([
      { kind: 'group', groupId, externalChatId: '-1001' },
    ]);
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
      renew: (request) => outbox.renew(request),
      ack: (request) => outbox.ack(request),
      moveToNewChatId: (move) => outbox.moveToNewChatId(move),
      deleteAckedUntil: (time) => outbox.deleteAckedUntil(time),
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

  it('acks each Notification once, and leases it no more', async () => {
    const start = new Date();
    now = start;
    const [first, second] = await twoLeased();
    await ack({ id: first, result: 'delivered' });

    // The leases have run out by then.
    const later = new Date(start.getTime() + HOUR);
    now = later;
    await ack(
      { id: first, result: 'unreachable' },
      { id: newId(systemClock, systemRandom), result: 'delivered' },
      { id: second.toUpperCase(), result: 'unreachable' },
      { id: second, result: 'delivered' },
    );

    expect(await storedAcks([first, second])).toEqual([
      { id: first, acked_at: start, ack_result: 'delivered' },
      { id: second, acked_at: later, ack_result: 'unreachable' },
    ]);
    const leased = (await lease()).map(({ id }) => id);
    expect(leased).not.toContain(first);
    expect(leased).not.toContain(second);
  });

  it('keeps the first of two acks at once', async () => {
    const [first, second] = await twoLeased();

    // The first ack holds its row, because its database transaction hasn't ended.
    await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          await ack({ id: first, result: 'delivered' });
          await pause();
        }),
      () => ack({ id: first, result: 'unreachable' }, { id: second, result: 'unreachable' }),
    );

    expect(await storedAcks([first, second])).toMatchObject([
      { id: first, ack_result: 'delivered' },
      { id: second, ack_result: 'unreachable' },
    ]);
  });

  it('renews only a live lease, and changes nothing about the others', async () => {
    const start = new Date();
    now = start;
    const [acked, ranOut] = await twoLeased();
    await ack({ id: acked, result: 'delivered' });
    now = new Date(start.getTime() + 4 * MINUTE);
    const [live] = await twoLeased();
    const unknown = newId(systemClock, systemRandom);

    now = new Date(start.getTime() + 5 * MINUTE);
    const renewal = await renew(ranOut, live.toUpperCase(), acked, unknown);

    expect(renewal).toEqual({ renewed: [live], lost: [ranOut, acked, unknown] });
    const leased = (await lease()).map(({ id }) => id);
    expect(leased).toContain(ranOut);
    expect(leased).not.toContain(acked);
    now = new Date(start.getTime() + 10 * MINUTE - 1);
    expect((await lease()).map(({ id }) => id)).not.toContain(live);
    now = new Date(start.getTime() + 10 * MINUTE);
    expect((await lease()).map(({ id }) => id)).toContain(live);
  });

  it('loses the lease of a Notification that a pull leases at once', async () => {
    const start = new Date();
    now = start;
    const [id] = await twoLeased();
    const runsOut = new Date(start.getTime() + 5 * MINUTE);

    // The pull holds its row, because its database transaction hasn't ended.
    const [pulled, renewal] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          now = runsOut;
          const leased = await lease();
          await pause();
          return leased;
        }),
      () => {
        // The renewal read the clock while the first lease was still live.
        now = new Date(runsOut.getTime() - 1);
        return renew(id);
      },
    );

    expect(pulled.map((notification) => notification.id)).toContain(id);
    expect(renewal).toEqual({ renewed: [], lost: [id] });
  });

  it('gives a pull no Notification whose lease is renewed at once', async () => {
    const start = new Date();
    now = start;
    const [id] = await twoLeased();
    const runsOut = new Date(start.getTime() + 5 * MINUTE);

    const [renewal, pulled] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          now = new Date(runsOut.getTime() - 1);
          const renewed = await renew(id);
          await pause();
          return renewed;
        }),
      () => {
        now = runsOut;
        return lease();
      },
    );

    expect(renewal).toEqual({ renewed: [id], lost: [] });
    expect(pulled.map((notification) => notification.id)).not.toContain(id);
  });

  it('keeps the later lease when an earlier renewal waited for a later one, and calls it lost', async () => {
    const start = new Date();
    now = start;
    const [id] = await twoLeased();

    const [later, earlier] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          now = new Date(start.getTime() + 2 * MINUTE);
          const renewed = await renew(id);
          await pause();
          return renewed;
        }),
      () => {
        // This renewal read the clock first, but it reaches the row second.
        now = new Date(start.getTime() + MINUTE);
        return renew(id);
      },
    );

    expect(later).toEqual({ renewed: [id], lost: [] });
    expect(earlier).toEqual({ renewed: [], lost: [id] });
    now = new Date(start.getTime() + 7 * MINUTE - 1);
    expect((await lease()).map((notification) => notification.id)).not.toContain(id);
    now = new Date(start.getTime() + 7 * MINUTE);
    expect((await lease()).map((notification) => notification.id)).toContain(id);
  });

  it('loses the lease of a Notification that is acked at once', async () => {
    const [first, second] = await twoLeased();

    const [, renewal] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          await ack({ id: first, result: 'delivered' });
          await pause();
        }),
      () => renew(second, first),
    );

    expect(renewal).toEqual({ renewed: [second], lost: [first] });
  });

  it('deletes a Notification 30 days after its ack, and never one that is not acked', async () => {
    const ackedAt = new Date();
    now = ackedAt;
    const [acked, notAcked] = await twoLeased();
    await ack({ id: acked, result: 'delivered' });
    const remaining = async () => (await storedAcks([acked, notAcked])).map(({ id }) => id);

    now = new Date(ackedAt.getTime() + 30 * 24 * HOUR - 1000);
    await backend.get(NotificationCleanup).cleanUp();
    expect(await remaining()).toEqual([acked, notAcked]);

    now = new Date(ackedAt.getTime() + 30 * 24 * HOUR);
    await backend.get(NotificationCleanup).cleanUp();
    expect(await remaining()).toEqual([notAcked]);
  });
});
