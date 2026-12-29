import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';

/** A Group or a Member as a Notification names it: with the name it had when it was written. */
export interface NamedRef {
  readonly id: Id;
  readonly name: string;
}

/**
 * A Transaction as `GET /v1/transactions/{transaction_id}` shows it to the recipient. The ledger
 * module builds the rest of its fields, and nothing here reads them.
 */
interface ShownTransaction {
  readonly id: Id;
  readonly [field: string]: unknown;
}

/** Someone recorded a Transaction that the recipient is a Party of. */
interface TransactionRecorded {
  readonly type: 'transaction_recorded';
  readonly data: {
    readonly transaction: ShownTransaction;
    /** The recipient's Share in cents, or `null` when they have none. */
    readonly my_share: number | null;
  };
}

/**
 * A Transaction put money in the recipient's Untracked money, so they have to pick an Account for
 * it.
 */
interface UntrackedMoneyAdded {
  readonly type: 'untracked_money_added';
  readonly data: {
    readonly transaction: ShownTransaction;
    /** The money that went there, in cents. */
    readonly amount: number;
    /** Whether the recipient paid the money or received it. */
    readonly direction: 'paid' | 'received';
    /** The recipient's Share in cents, or `null` when they have none. */
    readonly my_share: number | null;
  };
}

/**
 * Someone edited a Transaction that the recipient recorded, or was a Party of before the edit, or
 * is one of now.
 */
interface TransactionEdited {
  readonly type: 'transaction_edited';
  readonly data: {
    /** As the recipient saw it before the edit. It can look the same as `current`. */
    readonly previous: ShownTransaction;
    readonly current: ShownTransaction;
    readonly edited_by: NamedRef;
  };
}

/** Someone deleted a Transaction that the recipient recorded or was a Party of at the end. */
interface TransactionDeleted {
  readonly type: 'transaction_deleted';
  readonly data: {
    /** As it was before the delete, with `deleted_at` set. */
    readonly transaction: ShownTransaction;
    readonly deleted_by: NamedRef;
  };
}

/** A User joined the Group. */
interface MemberJoined {
  readonly type: 'member_joined';
  readonly data: { readonly group: NamedRef; readonly member: NamedRef };
}

/** A Member renamed the Group. `group` has the new name. */
interface GroupRenamed {
  readonly type: 'group_renamed';
  readonly data: {
    readonly group: NamedRef;
    readonly old_name: string;
    readonly new_name: string;
    readonly renamed_by: NamedRef;
  };
}

/** A Member linked the Group to a chat. */
interface ChatLinked {
  readonly type: 'chat_linked';
  readonly data: {
    readonly group: NamedRef;
    readonly chat_title: string;
    readonly linked_by: NamedRef;
  };
}

/** The Group's chat was unlinked. */
interface ChatUnlinked {
  readonly type: 'chat_unlinked';
  readonly data: {
    readonly group: NamedRef;
    readonly chat_title: string;
    /** `null` when someone removed the bot from the chat. */
    readonly unlinked_by: NamedRef | null;
    /** The contract also has `last_member_left`, for a Group that ends. No Group ends yet. */
    readonly reason: null;
  };
}

/**
 * What a Notification tells, by its type. `data` has the shape the contract gives it, because it
 * is stored and sent as it is.
 */
export type NotificationContent =
  | TransactionRecorded
  | UntrackedMoneyAdded
  | TransactionEdited
  | TransactionDeleted
  | MemberJoined
  | GroupRenamed
  | ChatLinked
  | ChatUnlinked;

/** A User, in their private chat. */
interface UserRecipient {
  readonly kind: 'user';
  readonly userId: Id;
  /** The User's own id in the Channel, such as a Telegram user id. */
  readonly externalId: string;
}

/** A Group, in its linked chat. */
interface GroupRecipient {
  readonly kind: 'group';
  readonly groupId: Id;
  /**
   * The Channel's own id for the chat. When the chat gets a new id, a Notification that isn't
   * acked gets it too.
   */
  readonly externalChatId: string;
}

/** Whom a Notification goes to. */
export type Recipient = UserRecipient | GroupRecipient;

/**
 * A message to one recipient, which one Channel delivers. Whom it goes to and the content are fixed
 * when it is written, so a later rename doesn't change them. Only the id of a Group's chat can
 * change.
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
