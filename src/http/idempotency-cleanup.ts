import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { errorName } from '../logging.js';
import { CLOCK, type Clock } from '../shared/clock.js';
import { IdempotentRequests } from './idempotent-requests.js';

/** How often the cleanup runs. A response is then gone at most this long after its retention. */
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Deletes the stored responses past their retention, every `CLEANUP_INTERVAL_MS`. */
@Injectable()
export class IdempotencyCleanup implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(IdempotencyCleanup.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly requests: IdempotentRequests,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.cleanUp(), CLEANUP_INTERVAL_MS);
    // The timer alone doesn't keep the process running.
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async cleanUp(): Promise<void> {
    try {
      await this.requests.deleteExpired(this.clock.now());
    } catch (error) {
      // The next run tries again.
      this.logger.warn('The cleanup of stored idempotent responses failed', {
        error: errorName(error),
      });
    }
  }
}
