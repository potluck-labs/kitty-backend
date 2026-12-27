import { Injectable } from '@nestjs/common';
import { type Selectable, sql } from 'kysely';
import type { Notifications } from '../../database/tables.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type {
  AckBatch,
  ChatMove,
  LeaseRequest,
  NotificationOutbox,
  RenewalRequest,
} from '../application/notification-outbox.js';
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
          ...recipientColumns(recipient),
          data: JSON.stringify(data),
          created_at: createdAt,
        })),
      )
      .execute();
  }

  async lease({ channel, limit, now, leasedUntil }: LeaseRequest): Promise<Notification[]> {
    const rows = await this.database
      .get()
      .with('due', (db) =>
        db
          .selectFrom('notifications')
          .select('id')
          .where('channel', '=', channel)
          .where('acked_at', 'is', null)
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

  async renew({ channel, ids, now, leasedUntil }: RenewalRequest): Promise<ReadonlySet<Id>> {
    const rows = await this.database
      .get()
      .with('live', (db) =>
        db
          .selectFrom('notifications')
          .select('id')
          .where('id', '=', sql<Id>`any(${[...ids]}::uuid[])`)
          .where('channel', '=', channel)
          .where('acked_at', 'is', null)
          .where('leased_until', '>', now)
          // Leaves out what a pull leased after `now`, also while this waited for its row.
          .where('leased_until', '<=', leasedUntil)
          // In the same order as `ack`, so the two never block each other for good. When it waits
          // for a pull or an ack, it checks the row again as that one left it.
          .orderBy('id')
          .forUpdate(),
      )
      .updateTable('notifications')
      .from('live')
      .whereRef('notifications.id', '=', 'live.id')
      .set({ leased_until: leasedUntil })
      .returning('notifications.id')
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  async ack({ channel, results, now }: AckBatch): Promise<void> {
    const ids = [...results.keys()];
    const acks = sql<{ id: string; result: string }>`
      unnest(${ids}::uuid[], ${[...results.values()]}::text[])
    `.as<'ack'>(sql`ack (id, result)`);
    await this.database
      .get()
      .with('due', (db) =>
        db
          .selectFrom('notifications')
          .innerJoin(acks, 'ack.id', 'notifications.id')
          .select(['notifications.id', 'ack.result'])
          .where('notifications.channel', '=', channel)
          .where('notifications.acked_at', 'is', null)
          // Two calls at once lock their rows in the same order, so neither blocks the other for
          // good. The second one waits, and then leaves out what the first one acked.
          .orderBy('notifications.id')
          .forUpdate('notifications'),
      )
      .updateTable('notifications')
      .from('due')
      .whereRef('notifications.id', '=', 'due.id')
      .set((update) => ({ acked_at: now, ack_result: update.ref('due.result') }))
      .execute();
  }

  async moveToNewChatId({ channel, oldChatId, newChatId }: ChatMove): Promise<void> {
    await this.database
      .get()
      .with('due', (db) =>
        db
          .selectFrom('notifications')
          .select('id')
          .where('channel', '=', channel)
          .where('recipient_kind', '=', 'group')
          .where('recipient_external_id', '=', oldChatId)
          .where('acked_at', 'is', null)
          // In the same order as `ack` and `renew`, so none of them blocks another for good. When
          // it waits for an ack, it checks the row again, and leaves it out.
          .orderBy('id')
          .forUpdate(),
      )
      .updateTable('notifications')
      .from('due')
      .whereRef('notifications.id', '=', 'due.id')
      .set({ recipient_external_id: newChatId })
      .execute();
  }

  async deleteAckedUntil(time: Date): Promise<void> {
    await this.database.get().deleteFrom('notifications').where('acked_at', '<=', time).execute();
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

function recipientColumns(recipient: Recipient) {
  return recipient.kind === 'user'
    ? {
        recipient_kind: recipient.kind,
        recipient_user_id: recipient.userId,
        recipient_group_id: null,
        recipient_external_id: recipient.externalId,
      }
    : {
        recipient_kind: recipient.kind,
        recipient_user_id: null,
        recipient_group_id: recipient.groupId,
        recipient_external_id: recipient.externalChatId,
      };
}

function recipientOf(row: Selectable<Notifications>): Recipient {
  const {
    recipient_user_id: userId,
    recipient_group_id: groupId,
    recipient_external_id: externalId,
  } = row;
  // A CHECK gives every row the id that its kind needs, and no other.
  if (userId !== null) return { kind: 'user', userId, externalId };
  if (groupId !== null) return { kind: 'group', groupId, externalChatId: externalId };
  throw new Error('The Notification has no recipient.');
}
