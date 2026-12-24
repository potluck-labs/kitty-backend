import { Controller, Get, Inject, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';
import { type Kysely, sql } from 'kysely';
import { DATABASE, type Database } from '../database/database.js';
import { NoticeExempt } from '../http/actor.js';

/** How long `GET /health` waits for Postgres, so a hung database still gets a 503. */
const DATABASE_TIMEOUT_MS = 2_000;

/** `GET /health`: no API key and no `/v1`. The deploy step and Healthchecks.io call it. */
@Controller()
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(@Inject(DATABASE) private readonly database: Kysely<Database>) {}

  // The response is written by hand because the body is empty for both statuses.
  @Get('health')
  @NoticeExempt()
  async getHealth(@Res() response: Response): Promise<void> {
    const status = (await this.canReachDatabase()) ? 200 : 503;
    response.status(status).end();
  }

  private async canReachDatabase(): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Postgres did not answer within ${DATABASE_TIMEOUT_MS} ms.`));
      }, DATABASE_TIMEOUT_MS);
    });
    try {
      await Promise.race([sql`select 1`.execute(this.database), timeout]);
      return true;
    } catch (error) {
      this.logger.warn('The database is unreachable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
