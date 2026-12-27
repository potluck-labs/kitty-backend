import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AckNotifications } from '../../src/notifications/application/ack-notifications.js';
import { NotificationsFrontDesk } from '../../src/notifications/application/front-desk.js';
import { NotificationCleanup } from '../../src/notifications/application/notification-cleanup.js';
import { systemClock } from '../../src/shared/clock.js';
import { HourlyJobs } from '../../src/shared/hourly-jobs.js';
import { countingRandom, InMemoryOutbox } from '../support/fakes.js';

const HOUR = 60 * 60 * 1000;

describe('the cleanup of acked Notifications', () => {
  const hourlyJobs = new HourlyJobs();

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-27T09:00:00.000Z') });
  });

  afterEach(() => {
    hourlyJobs.onApplicationShutdown();
    vi.useRealTimers();
  });

  it('runs every hour, and deletes one 30 days after its ack', async () => {
    const outbox = new InMemoryOutbox();
    await new NotificationsFrontDesk(outbox, systemClock, countingRandom()).write({
      channel: 'telegram',
      recipients: ['ana', 'cem'].map((userId) => ({ kind: 'user', userId, externalId: userId })),
      content: {
        type: 'member_joined',
        data: { group: { id: 'flat', name: 'Flat 3B' }, member: { id: 'ben', name: 'Ben' } },
      },
    });
    const [acked, notAcked] = outbox.all();
    await new AckNotifications(outbox, systemClock).execute({
      channel: 'telegram',
      acks: [{ id: acked?.id ?? '', result: 'delivered' }],
    });

    new NotificationCleanup(outbox, hourlyJobs, systemClock).onApplicationBootstrap();

    await vi.advanceTimersByTimeAsync((30 * 24 - 1) * HOUR);
    expect(outbox.all()).toEqual([acked, notAcked]);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(outbox.all()).toEqual([notAcked]);
  });
});
