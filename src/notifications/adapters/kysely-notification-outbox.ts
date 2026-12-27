import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import type { Notifications } from '../../database/tables.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Channel } from '../../shared/channel.js';
import type { NotificationOutbox } from '../application/notification-outbox.js';
import type { Notification, NotificationContent, Recipient } from '../domain/notification.js';

/** The outbox in `notifications`. */
@Injectable()
export class KyselyNotificationOutbox implements NotificationOutbox {
  constructor(private readonly database: CurrentDatabase) {}

  async add(notifications: readonly Notification[]): Promise<void> {
    // Postgres has no empty `values`.
    if (notifications.length === 0) return;
    await this.database
      .get()
      .insertInto('notifications')
      .values(
        notifications.map(({ id, channel, type, recipient, data, createdAt }) => ({
          id,
          channel,
          type,
          recipient_kind: recipient.kind,
          recipient_user_id: recipient.userId,
          recipient_external_id: recipient.externalId,
          data: JSON.stringify(data),
          created_at: createdAt,
        })),
      )
      .execute();
  }

  async lease({
    channel,
    limit,
    now,
    leasedUntil,
  }: Parameters<NotificationOutbox['lease']>[0]): Promise<Notification[]> {
    const rows = await this.database
      .get()
      .with('due', (db) =>
        db
          .selectFrom('notifications')
          .select('id')
          .where('channel', '=', channel)
          .where((where) =>
            where.or([where('leased_until', 'is', null), where('leased_until', '<=', now)]),
          )
          // A UUIDv7 starts with its time, so this is the oldest first.
          .orderBy('id')
          .limit(limit)
          // Passes over what another pull is leasing right now, instead of waiting for it. What
          // one has just leased is checked again with its new lease, and left out.
          .forUpdate()
          .skipLocked(),
      )
      .updateTable('notifications')
      .from('due')
      .whereRef('notifications.id', '=', 'due.id')
      .set({ leased_until: leasedUntil })
      .returningAll('notifications')
      .execute();
    // An `update` returns its rows in any order.
    return rows.map(notificationOf).sort((a, b) => (a.id < b.id ? -1 : 1));
  }
}

function notificationOf(row: Selectable<Notifications>): Notification {
  return {
    // The row was written from a `NotificationContent`, so its type and data belong together.
    ...({ type: row.type, data: row.data } as unknown as NotificationContent),
    id: row.id,
    channel: row.channel as Channel,
    recipient: recipientOf(row),
    createdAt: row.created_at,
  };
}

function recipientOf(row: Selectable<Notifications>): Recipient {
  // A CHECK gives every row with a User as its recipient a User id.
  if (row.recipient_user_id === null) throw new Error('The Notification has no recipient.');
  return { kind: 'user', userId: row.recipient_user_id, externalId: row.recipient_external_id };
}
