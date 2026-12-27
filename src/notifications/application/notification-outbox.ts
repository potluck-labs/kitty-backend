import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { AckResult, Notification } from '../domain/notification.js';

export interface LeaseRequest {
  channel: Channel;
  /** The most Notifications to lease. */
  limit: number;
  now: Date;
  /** When the lease runs out. From that moment on, another call can lease the Notification. */
  leasedUntil: Date;
}

export interface RenewalRequest {
  channel: Channel;
  ids: readonly Id[];
  now: Date;
  /** When the renewed leases run out. */
  leasedUntil: Date;
}

export interface AckBatch {
  channel: Channel;
  /** How delivery ended, by the id of the Notification. */
  results: ReadonlyMap<Id, AckResult>;
  now: Date;
}

export interface ChatMove {
  /** The Channel whose chat it is. */
  channel: Channel;
  oldChatId: string;
  newChatId: string;
}

/**
 * The Notifications that Channels deliver (ADR 0005). An acked one stays for a while, but no
 * call leases it again.
 */
export interface NotificationOutbox {
  /** Saves new Notifications, in the unit of work that is running. */
  add(notifications: readonly Notification[]): Promise<void>;
  /**
   * Leases the oldest Notifications of the Channel that are not acked and under no lease at
   * `now`, and returns them, the oldest first. Two calls at once never lease the same one, and
   * neither waits for the other: a call passes over what another one is leasing.
   */
  lease(request: LeaseRequest): Promise<Notification[]>;
  /**
   * Renews the leases of the Channel's Notifications that are not acked and under a lease at
   * `now`. Returns the ids it renewed, and changes nothing about the others. A lease that ends
   * after `leasedUntil` was made later than `now`, by a pull that got the Notification while
   * this call was on its way, so it isn't renewed.
   *
   * That can also be another renewal of the same id, with a later `now`, that this call waited
   * for. The later lease stays and this call leaves the id out, though the Channel still has the
   * Notification. This is on purpose: a lease doesn't say whether a pull or a renewal made it, and
   * to renew one that another pull has would let the Channel deliver the Notification twice.
   */
  renew(request: RenewalRequest): Promise<ReadonlySet<Id>>;
  /**
   * Acks the Channel's Notifications, also those whose lease ran out. Ignores an id that is
   * already acked, also by a call at the same time, and one that the Channel doesn't have.
   */
  ack(batch: AckBatch): Promise<void>;
  /**
   * Gives the Channel's Notifications to a Group's chat with the old id the new one, when they are
   * not acked. A leased one keeps its lease. One that is being acked at the same time stays acked,
   * and keeps the old id when the ack comes first. A Notification to a User never changes.
   */
  moveToNewChatId(move: ChatMove): Promise<void>;
  /** Deletes every Channel's Notifications that were acked at `time` or earlier. */
  deleteAckedUntil(time: Date): Promise<void>;
}

export const NOTIFICATION_OUTBOX = Symbol('NotificationOutbox');
