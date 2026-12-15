import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { type Kysely, sql } from 'kysely';
import { DATABASE, type Database } from '../database/database.js';

/** `GET /health`: no API key and no `/v1`. The deploy step and Healthchecks.io call it. */
@Controller()
export class HealthController {
  constructor(@Inject(DATABASE) private readonly database: Kysely<Database>) {}

  // The response is written by hand because the body is empty for both statuses.
  @Get('health')
  async getHealth(@Res() response: Response): Promise<void> {
    const status = (await this.canReachDatabase()) ? 200 : 503;
    response.status(status).end();
  }

  private async canReachDatabase(): Promise<boolean> {
    try {
      await sql`select 1`.execute(this.database);
      return true;
    } catch {
      return false;
    }
  }
}
