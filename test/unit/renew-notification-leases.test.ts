import { describe, expect, it } from 'vitest';
import { AckNotifications } from '../../src/notifications/application/ack-notifications.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import { RenewNotificationLeases } from '../../src/notifications/application/renew-notification-leases.js';
import { countingRandom, InMemoryOutbox } from '../support/fakes.js';

const UNKNOWN_ID = '01a0c5a1-0000-7000-8000-000000000000';

/** The outbox over the fake, with two Notifications in it, both leased at 09:00. */
async function setUp() {
  let now = new Date('2026-12-27T09:00:00.000Z');
  const clock = { now: () => now };
  const outbox = new InMemoryOutbox();
  await new NotificationsFrontDesk(outbox, clock, countingRandom()).write({
    channel: 'telegram',
    recipients: ['ana', 'cem'].map((userId) => ({ kind: 'user', userId, externalId: userId })),
    content: {
      type: 'member_joined',
      data: { group: { id: 'flat', name: 'Flat 3B' }, member: { id: 'ben', name: 'Ben' } },
    },
  });
  const leaseUseCase = new LeaseNotifications(outbox, clock);
  const ackUseCase = new AckNotifications(outbox, clock);
  const renewUseCase = new RenewNotificationLeases(outbox, clock);
  const lease = async () => {
    const leased = await leaseUseCase.execute({ channel: 'telegram', limit: 50 });
    return leased.map(({ id }) => id);
  };
  const [first = '', second = ''] = await lease();
  return {
    first,
    second,
    lease,
    setClock: (time: string) => (now = new Date(time)),
    ack: (id: string) =>
      ackUseCase.execute({ channel: 'telegram', acks: [{ id, result: 'delivered' }] }),
    renew: (...ids: string[]) => renewUseCase.execute({ channel: 'telegram', ids }),
  };
}

describe('renewing the leases of Notifications', () => {
  it('gives a live lease 5 minutes from now, and leaves the others as they are', async () => {
    const { first, second, lease, renew, setClock } = await setUp();
    setClock('2026-12-27T09:04:00.000Z');

    expect(await renew(first)).toEqual({ renewed: [first], lost: [] });

    setClock('2026-12-27T09:08:59.999Z');
    expect(await lease()).toEqual([second]);
    setClock('2026-12-27T09:09:00.000Z');
    expect(await lease()).toEqual([first]);
  });

  it('loses one whose lease ran out, and leaves it to the next pull', async () => {
    const { first, second, lease, renew, setClock } = await setUp();
    setClock('2026-12-27T09:05:00.000Z');

    expect(await renew(first)).toEqual({ renewed: [], lost: [first] });

    expect(await lease()).toEqual([first, second]);
  });

  it('loses an acked one and an unknown one, and still renews the others', async () => {
    const { first, second, ack, renew } = await setUp();
    await ack(first);

    expect(await renew(first, UNKNOWN_ID, second)).toEqual({
      renewed: [second],
      lost: [first, UNKNOWN_ID],
    });
  });

  it('names an id once that the request repeats, also in upper case', async () => {
    const { first, renew } = await setUp();

    const renewal = await renew(first.toUpperCase(), first, UNKNOWN_ID, UNKNOWN_ID.toUpperCase());

    expect(renewal).toEqual({ renewed: [first], lost: [UNKNOWN_ID] });
  });

  it('loses one that a later pull leased while the renewal was on its way', async () => {
    const { first, lease, renew, setClock } = await setUp();
    setClock('2026-12-27T09:05:00.000Z');
    expect(await lease()).toContain(first);

    // The renewal read the clock just before the lease ran out.
    setClock('2026-12-27T09:04:59.999Z');
    expect(await renew(first)).toEqual({ renewed: [], lost: [first] });

    setClock('2026-12-27T09:09:59.999Z');
    expect(await lease()).toEqual([]);
    setClock('2026-12-27T09:10:00.000Z');
    expect(await lease()).toContain(first);
  });
});
