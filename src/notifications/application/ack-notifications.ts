import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import type { Ack, AckResult } from '../domain/notification.js';
import { NOTIFICATION_OUTBOX, type NotificationOutbox } from './notification-outbox.js';

export interface AckNotificationsRequest {
  /** The Channel that acks. An ack for another Channel's Notification is ignored. */
  channel: Channel;
  acks: readonly Ack[];
}

/**
 * Ends the delivery of Notifications, delivered or not. An ack counts also after the lease ran
 * out, because the message was sent. The first ack of a Notification stays.
 */
@Injectable()
export class AckNotifications {
  constructor(
    @Inject(NOTIFICATION_OUTBOX) private readonly outbox: NotificationOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ channel, acks }: AckNotificationsRequest): Promise<void> {
    const results = new Map<Id, AckResult>();
    for (const { id, result } of acks) {
      // The contract allows a UUID in upper case too.
      const key = id.toLowerCase();
      if (!results.has(key)) results.set(key, result);
    }
    await this.outbox.ack({ channel, results, now: this.clock.now() });
  }
}
