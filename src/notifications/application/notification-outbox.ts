import type { Channel } from '../../shared/channel.js';
import type { Notification } from '../domain/notification.js';

export interface LeaseRequest {
  channel: Channel;
  /** The most Notifications to lease. */
  limit: number;
  now: Date;
  /** When the lease runs out. From that moment on, another call can lease the Notification. */
  leasedUntil: Date;
}

/** The Notifications that Channels still have to deliver (ADR 0005). */
export interface NotificationOutbox {
  /** Saves new Notifications, in the unit of work that is running. */
  add(notifications: readonly Notification[]): Promise<void>;
  /**
   * Leases the oldest Notifications of the Channel that are under no lease at `now`, and returns
   * them, the oldest first. Two calls at once never lease the same one, and neither waits for the
   * other: a call passes over what another one is leasing.
   */
  lease(request: LeaseRequest): Promise<Notification[]>;
}

export const NOTIFICATION_OUTBOX = Symbol('NotificationOutbox');
