import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { errorName } from '../logging.js';

const HOUR_MS = 60 * 60 * 1000;

/** The jobs that run every hour while the backend is up, such as a cleanup. */
@Injectable()
export class HourlyJobs implements OnApplicationShutdown {
  private readonly logger = new Logger(HourlyJobs.name);
  private readonly timers: NodeJS.Timeout[] = [];

  /**
   * Runs the job every hour from now on, the first time in an hour. A run that fails is logged,
   * and the next one tries again.
   *
   * @param name What the log calls it, as the start of a sentence: "The cleanup of ...".
   */
  start(name: string, run: () => Promise<void>): void {
    const timer = setInterval(() => void this.runOnce(name, run), HOUR_MS);
    // The timer alone doesn't keep the process running.
    timer.unref();
    this.timers.push(timer);
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearInterval(timer);
  }

  private async runOnce(name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.logger.warn(`${name} failed`, { error: errorName(error) });
    }
  }
}
