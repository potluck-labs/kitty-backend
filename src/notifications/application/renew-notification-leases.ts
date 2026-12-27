import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import type { Id } from '../../shared/ids.js';
import { leaseEnd } from '../domain/lease.js';
import { NOTIFICATION_OUTBOX, type NotificationOutbox } from './notification-outbox.js';

export interface RenewNotificationLeasesRequest {
  /** The Channel that asks. Another Channel's Notification is lost to it. */
  channel: Channel;
  ids: readonly Id[];
}

/** Every id of the request, once and in lower case, in one of the two lists. */
export interface LeaseRenewal {
  renewed: Id[];
  /** The ones the Channel must not send: their lease ran out, or they are acked or unknown. */
  lost: Id[];
}

/** Gives a Channel more time to deliver the Notifications that it still has under a lease. */
@Injectable()
export class RenewNotificationLeases {
  constructor(
    @Inject(NOTIFICATION_OUTBOX) private readonly outbox: NotificationOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute({ channel, ids }: RenewNotificationLeasesRequest): Promise<LeaseRenewal> {
    const now = this.clock.now();
    // The contract allows a UUID in upper case too.
    const asked = [...new Set(ids.map((id) => id.toLowerCase()))];
    const renewed = await this.outbox.renew({
      channel,
      ids: asked,
      now,
      leasedUntil: leaseEnd(now),
    });
    return {
      renewed: asked.filter((id) => renewed.has(id)),
      lost: asked.filter((id) => !renewed.has(id)),
    };
  }
}
