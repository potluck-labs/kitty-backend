import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Notification } from '../domain/notification.js';
import { NOTIFICATION_OUTBOX, type NotificationOutbox } from './notification-outbox.js';

/** How long a Channel has to deliver a Notification before another pull gets it. */
const LEASE_MILLISECONDS = 5 * 60 * 1000;

export interface LeaseNotificationsRequest {
  /** The Channel that pulls. It gets only its own Notifications. */
  channel: Channel;
  /** The most Notifications to lease. */
  limit: number;
}

/** Hands a Channel the oldest Notifications it still has to deliver, each under a lease. */
@Injectable()
export class LeaseNotifications {
  constructor(
    @Inject(NOTIFICATION_OUTBOX) private readonly outbox: NotificationOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute({ channel, limit }: LeaseNotificationsRequest): Promise<Notification[]> {
    const now = this.clock.now();
    const leasedUntil = new Date(now.getTime() + LEASE_MILLISECONDS);
    return this.outbox.lease({ channel, limit, now, leasedUntil });
  }
}
