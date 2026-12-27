import { Controller, Get, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { channelOf } from '../../../http/api-key.js';
import { LeaseNotifications } from '../../application/lease-notifications.js';
import type { Notification } from '../../domain/notification.js';

/** The contract's `limit` when the request leaves it out. */
const DEFAULT_LIMIT = 50;

/** `/v1/notifications`: Channel calls, with the API key but no `Kitty-Actor`. */
@Controller('v1/notifications')
export class NotificationsController {
  constructor(private readonly leaseNotifications: LeaseNotifications) {}

  /** The request check has held `limit` to a whole number from 1 to 50. */
  @Get()
  async lease(@Req() request: Request, @Query('limit') limit?: string) {
    const notifications = await this.leaseNotifications.execute({
      channel: channelOf(request),
      limit: limit === undefined ? DEFAULT_LIMIT : Number(limit),
    });
    return notifications.map(notificationBody);
  }
}

/** The contract's `Notification`. */
function notificationBody({ id, type, recipient, createdAt, data }: Notification) {
  return {
    id,
    type,
    recipient: {
      kind: recipient.kind,
      user_id: recipient.userId,
      external_id: recipient.externalId,
    },
    created_at: createdAt.toISOString(),
    data,
  };
}
