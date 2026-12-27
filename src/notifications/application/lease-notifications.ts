import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { leaseEnd } from '../domain/lease.js';
import type { Notification } from '../domain/notification.js';
import { NOTIFICATION_OUTBOX, type NotificationOutbox } from './notification-outbox.js';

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
    return this.outbox.lease({ channel, limit, now, leasedUntil: leaseEnd(now) });
  }
}
