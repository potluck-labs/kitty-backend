import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { CLOCK, type Clock } from '../shared/clock.js';
import { HourlyJobs } from '../shared/hourly-jobs.js';
import { IdempotentRequests } from './idempotent-requests.js';

/**
 * Deletes the stored responses past their retention, every hour. A response is then gone at most
 * an hour after its retention.
 */
@Injectable()
export class IdempotencyCleanup implements OnApplicationBootstrap {
  constructor(
    private readonly requests: IdempotentRequests,
    private readonly hourlyJobs: HourlyJobs,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    this.hourlyJobs.start('The cleanup of stored idempotent responses', async () => {
      await this.requests.deleteExpired(this.clock.now());
    });
  }
}
