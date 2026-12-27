import { describe, expect, it } from 'vitest';
import { AckNotifications } from '../../src/notifications/application/ack-notifications.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import type { Ack } from '../../src/notifications/domain/notification.js';
import { countingRandom, InMemoryOutbox } from '../support/fakes.js';

const LEASED_AT = '2026-12-27T09:00:00.000Z';
const LEASE_RUNS_OUT_AT = '2026-12-27T09:05:00.000Z';

/** The outbox over the fake, with two Notifications in it, both leased. */
async function setUp() {
  let now = new Date(LEASED_AT);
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
  const lease = async () => {
    const leased = await leaseUseCase.execute({ channel: 'telegram', limit: 50 });
    return leased.map(({ id }) => id);
  };
  const [first = '', second = ''] = await lease();
  return {
    first,
    second,
    outbox,
    lease,
    setClock: (time: string) => (now = new Date(time)),
    ack: (...acks: Ack[]) => ackUseCase.execute({ channel: 'telegram', acks }),
  };
}

describe('acking Notifications', () => {
  it.each(['delivered', 'unreachable'] as const)(
    'ends the delivery of one acked as %s, and of no other',
    async (result) => {
      const { first, second, lease, ack, setClock } = await setUp();

      await ack({ id: first, result });

      setClock(LEASE_RUNS_OUT_AT);
      expect(await lease()).toEqual([second]);
    },
  );

  it('counts an ack after the lease ran out', async () => {
    const { first, second, lease, ack, setClock } = await setUp();
    setClock('2026-12-27T09:05:00.001Z');

    await ack({ id: first, result: 'delivered' });

    expect(await lease()).toEqual([second]);
  });

  it('keeps the first ack, and still counts the others in the request', async () => {
    const { first, second, outbox, ack, setClock } = await setUp();
    await ack({ id: first, result: 'delivered' });
    setClock('2026-12-27T09:01:00.000Z');

    await ack(
      { id: first, result: 'unreachable' },
      { id: '01a0c5a1-0000-7000-8000-000000000000', result: 'delivered' },
      { id: second, result: 'unreachable' },
    );

    expect(outbox.ackOf(first)).toEqual({ result: 'delivered', ackedAt: new Date(LEASED_AT) });
    expect(outbox.ackOf(second)).toEqual({
      result: 'unreachable',
      ackedAt: new Date('2026-12-27T09:01:00.000Z'),
    });
  });

  it('counts the first of two acks for one id in a request, also in upper case', async () => {
    const { first, outbox, ack } = await setUp();

    await ack(
      { id: first.toUpperCase(), result: 'unreachable' },
      { id: first, result: 'delivered' },
    );

    expect(outbox.ackOf(first)).toMatchObject({ result: 'unreachable' });
  });
});
