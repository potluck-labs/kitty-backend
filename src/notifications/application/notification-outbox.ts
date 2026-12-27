import type { Channel } from '../../shared/channel.js';
import type { Notification } from '../domain/notification.js';

/** The Notifications that Channels still have to deliver (ADR 0005). */
export interface NotificationOutbox {
  /** Saves new Notifications, in the unit of work that is running. */
  add(notifications: readonly Notification[]): Promise<void>;
  /**
   * Leases the oldest Notifications of the Channel that are under no lease at `now`, and returns
   * them, the oldest first. Two calls at once never lease the same one, and neither waits for the
   * other, so a call can return fewer than `limit` while another one runs.
   */
  lease(request: {
    channel: Channel;
    limit: number;
    now: Date;
    leasedUntil: Date;
  }): Promise<Notification[]>;
}

export const NOTIFICATION_OUTBOX = Symbol('NotificationOutbox');
