import type { INestApplication } from '@nestjs/common';
import { CurrentDatabase } from '../../src/database/transactions.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetInviteCode } from '../../src/groups/application/get-invite-code.js';
import { JoinGroup } from '../../src/groups/application/join-group.js';
import { LeaseNotifications } from '../../src/notifications/application/lease-notifications.js';
import type { Id } from '../../src/shared/ids.js';
import { signedUpActor } from './actors.js';
import type { Backend } from './backend.js';

/**
 * The id of a new Notification, leased now with every other one that is due. It is the one that
 * tells Ana about Ben, who joined her Group. Not over HTTP, as in `signedUpActor`.
 */
export async function leasedNotificationId(app: INestApplication): Promise<Id> {
  const ana = await signedUpActor(app);
  const ben = await signedUpActor(app);
  const { id: groupId } = await app
    .get(CreateGroup, { strict: false })
    .execute({ userId: ana.userId, channel: 'telegram', name: 'Flat 3B' });
  const inviteCode = await app
    .get(GetInviteCode, { strict: false })
    .execute({ userId: ana.userId, groupId });
  await app.get(JoinGroup, { strict: false }).execute({
    userId: ben.userId,
    channel: 'telegram',
    inviteCode,
    firstName: 'Ben',
    lastInitial: null,
  });
  const leased = await app
    .get(LeaseNotifications, { strict: false })
    .execute({ channel: 'telegram', limit: 50 });
  const id = leased.find(({ data }) => 'group' in data && data.group.id === groupId)?.id;
  if (id === undefined) throw new Error('The join wrote no Notification for Ana.');
  return id;
}

/** The types of this User's Notifications, oldest first, as the running unit of work sees them. */
export async function notificationTypesTo(backend: Backend, userId: Id): Promise<string[]> {
  const rows = await backend
    .get(CurrentDatabase)
    .get()
    .selectFrom('notifications')
    .where('recipient_user_id', '=', userId)
    .orderBy('created_at')
    .select('type')
    .execute();
  return rows.map(({ type }) => type);
}
