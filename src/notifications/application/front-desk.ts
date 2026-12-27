import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import type { NotificationContent, Recipient } from '../domain/notification.js';
import { NOTIFICATION_OUTBOX, type NotificationOutbox } from './notification-outbox.js';

export type { NotificationContent, Recipient };

/** What other modules may ask of the notifications module (ADR 0007). */
@Injectable()
export class NotificationsFrontDesk {
  constructor(
    @Inject(NOTIFICATION_OUTBOX) private readonly outbox: NotificationOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  /**
   * Writes one Notification with this content to each recipient, for the Channel to pull. Call it
   * in the unit of work that makes the change, so both are saved or neither is (ADR 0005). The
   * caller looks up the recipients, because a front desk asks no other one (local ADR 0010).
   */
  async write(request: {
    channel: Channel;
    recipients: readonly Recipient[];
    content: NotificationContent;
  }): Promise<void> {
    const createdAt = this.clock.now();
    await this.outbox.add(
      request.recipients.map((recipient) => ({
        ...request.content,
        id: newId(this.clock, this.random),
        channel: request.channel,
        recipient,
        createdAt,
      })),
    );
  }
}
