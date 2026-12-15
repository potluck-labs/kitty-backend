import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { readApiVersion } from './contract/api-version.js';
import { apiVersionHeader } from './http/api-version-header.js';
import { requestLog } from './http/request-log.js';
import { createLogger } from './logging.js';
import { type Clock, systemClock } from './shared/clock.js';
import { type Random, systemRandom } from './shared/random.js';

export interface AppOptions {
  databaseUrl: string;
  /** Tests pass a fixed clock. The default is the system clock. */
  clock?: Clock;
  /** Tests pass fixed random values. The default is the system's secure random source. */
  random?: Random;
}

/** Builds the whole backend. `main.ts` and the HTTP tests both start it from here. */
export async function createApp({
  databaseUrl,
  clock = systemClock,
  random = systemRandom,
}: AppOptions): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({ databaseUrl, clock, random }),
    { logger: createLogger() },
  );
  app.disable('x-powered-by');
  app.use(apiVersionHeader(readApiVersion()));
  app.use(requestLog(new Logger('HttpRequest')));
  return app;
}
