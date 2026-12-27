import { Global, Module } from '@nestjs/common';
import { NotificationsController } from './adapters/http/notifications.controller.js';
import { KyselyNotificationOutbox } from './adapters/kysely-notification-outbox.js';
import { NotificationCleanup } from './adapters/notification-cleanup.js';
import { AckNotifications } from './application/ack-notifications.js';
import { NotificationsFrontDesk } from './application/front-desk.js';
import { LeaseNotifications } from './application/lease-notifications.js';
import { NOTIFICATION_OUTBOX } from './application/notification-outbox.js';
import { RenewNotificationLeases } from './application/renew-notification-leases.js';

/**
 * The notifications module (ADR 0007): the outbox. Global, so other modules reach its front desk
 * without importing this module.
 */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [
    { provide: NOTIFICATION_OUTBOX, useClass: KyselyNotificationOutbox },
    LeaseNotifications,
    RenewNotificationLeases,
    AckNotifications,
    NotificationCleanup,
    NotificationsFrontDesk,
  ],
  exports: [NotificationsFrontDesk],
})
export class NotificationsModule {}
