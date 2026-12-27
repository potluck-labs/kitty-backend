import { describe, expect, it } from 'vitest';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import { countingRandom, InMemoryOutbox } from '../support/fakes.js';

/** The outbox over the fake, with one Notification in it for each of these Users. */
async function setUp(...userIds: string[]) {
  let now = new Date('2026-12-27T09:00:00.000Z');
  const clock = { now: () => now };
  const outbox = new InMemoryOutbox();
  await new NotificationsFrontDesk(outbox, clock, countingRandom()).write({
    channel: 'telegram',
    recipients: userIds.map((userId) => ({ kind: 'user', userId, externalId: `tg-${userId}` })),
    content: {
      type: 'member_joined',
      data: { group: { id: 'flat', name: 'Flat 3B' }, member: { id: 'ben', name: 'Ben' } },
    },
  });
  const useCase = new LeaseNotifications(outbox, clock);
  return {
    setClock: (time: string) => (now = new Date(time)),
    lease: async (limit = 50) => {
      const leased = await useCase.execute({ channel: 'telegram', limit });
      return leased.map(({ recipient }) => (recipient.kind === 'user' ? recipient.userId : null));
    },
  };
}

describe('leasing Notifications', () => {
  it('leases each for 5 minutes', async () => {
    const { lease, setClock } = await setUp('ana');

    expect(await lease()).toEqual(['ana']);
    setClock('2026-12-27T09:04:59.999Z');
    expect(await lease()).toEqual([]);
    setClock('2026-12-27T09:05:00.000Z');
    expect(await lease()).toEqual(['ana']);
  });

  it('leases no more than the limit, and the rest to the next pull', async () => {
    const { lease } = await setUp('ana', 'cem', 'dee');

    const first = await lease(2);
    const second = await lease(2);

    expect(first).toHaveLength(2);
    expect(second).toHaveLength(1);
    expect([...first, ...second].sort()).toEqual(['ana', 'cem', 'dee']);
  });
});
