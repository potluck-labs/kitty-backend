import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { channelOf } from '../../../http/api-key.js';
import type { Id } from '../../../shared/ids.js';
import { AckNotifications } from '../../application/ack-notifications.js';
import { LeaseNotifications } from '../../application/lease-notifications.js';
import {
  type LeaseRenewal,
  RenewNotificationLeases,
} from '../../application/renew-notification-leases.js';
import type { Ack, Notification, Recipient } from '../../domain/notification.js';

/** The contract's `limit` when the request leaves it out. */
const DEFAULT_LIMIT = 50;

/** The body of `POST /v1/notifications/lease-renewals`. The request check has held it to this. */
interface LeaseRenewalRequest {
  ids: Id[];
}

/** The body of `POST /v1/notifications/acks`. The request check has held it to `AckRequest`. */
interface AckRequest {
  acks: Ack[];
}

/** `/v1/notifications`: Channel calls, with the API key but no `Kitty-Actor`. */
@Controller('v1/notifications')
export class NotificationsController {
  constructor(
    private readonly leaseNotifications: LeaseNotifications,
    private readonly renewNotificationLeases: RenewNotificationLeases,
    private readonly ackNotifications: AckNotifications,
  ) {}

  /** The request check has held `limit` to a whole number from 1 to 50. */
  @Get()
  async lease(@Req() request: Request, @Query('limit') limit?: string) {
    const notifications = await this.leaseNotifications.execute({
      channel: channelOf(request),
      limit: limit === undefined ? DEFAULT_LIMIT : Number(limit),
    });
    return notifications.map(notificationBody);
  }

  /** The contract's `LeaseRenewal` is what the use case returns. */
  @Post('lease-renewals')
  @HttpCode(200)
  renew(@Req() request: Request, @Body() { ids }: LeaseRenewalRequest): Promise<LeaseRenewal> {
    return this.renewNotificationLeases.execute({ channel: channelOf(request), ids });
  }

  @Post('acks')
  @HttpCode(204)
  async ack(@Req() request: Request, @Body() { acks }: AckRequest): Promise<void> {
    await this.ackNotifications.execute({ channel: channelOf(request), acks });
  }
}

/** The contract's `Notification`. */
function notificationBody({ id, type, recipient, createdAt, data }: Notification) {
  return {
    id,
    type,
    recipient: recipientBody(recipient),
    created_at: createdAt.toISOString(),
    data,
  };
}

/** The contract's `NotificationRecipient`. */
function recipientBody(recipient: Recipient) {
  return recipient.kind === 'user'
    ? { kind: recipient.kind, user_id: recipient.userId, external_id: recipient.externalId }
    : {
        kind: recipient.kind,
        group_id: recipient.groupId,
        external_chat_id: recipient.externalChatId,
      };
}
