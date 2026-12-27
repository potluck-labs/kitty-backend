import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { HourlyJobs } from '../../shared/hourly-jobs.js';
import {
  NOTIFICATION_OUTBOX,
  type NotificationOutbox,
} from '../application/notification-outbox.js';

/** How long an acked Notification is kept. After that it goes, because its `data` holds names. */
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Deletes the Notifications that were acked at least `RETENTION_MS` ago, every hour. */
@Injectable()
export class NotificationCleanup implements OnApplicationBootstrap {
  constructor(
    @Inject(NOTIFICATION_OUTBOX) private readonly outbox: NotificationOutbox,
    private readonly hourlyJobs: HourlyJobs,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    this.hourlyJobs.start('The cleanup of acked Notifications', () => this.cleanUp());
  }

  async cleanUp(): Promise<void> {
    await this.outbox.deleteAckedUntil(new Date(this.clock.now().getTime() - RETENTION_MS));
  }
}
