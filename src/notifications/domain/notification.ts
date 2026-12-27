import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';

/** A Group or a Member as a Notification names it: with the name it had when it was written. */
export interface NamedRef {
  readonly id: Id;
  readonly name: string;
}

/**
 * What a Notification tells, by its type. `data` has the shape the contract gives it, because it
 * is stored and sent as it is.
 */
export interface NotificationContent {
  /** A User joined the Group. */
  readonly type: 'member_joined';
  readonly data: { readonly group: NamedRef; readonly member: NamedRef };
}

/** Whom a Notification goes to: a User, in their private chat. */
export interface Recipient {
  readonly kind: 'user';
  readonly userId: Id;
  /** The User's own id in the Channel, such as a Telegram user id. */
  readonly externalId: string;
}

/**
 * A message to one recipient, which one Channel delivers. The recipient and the content are fixed
 * when it is written, so a later rename doesn't change them.
 */
export type Notification = NotificationContent & {
  readonly id: Id;
  readonly channel: Channel;
  readonly recipient: Recipient;
  readonly createdAt: Date;
};

/** How delivery ended. An unreachable User gets no fallback, so both end it for good. */
export type AckResult = 'delivered' | 'unreachable';

/** A Channel's word that it is done with a Notification. */
export interface Ack {
  readonly id: Id;
  readonly result: AckResult;
}
