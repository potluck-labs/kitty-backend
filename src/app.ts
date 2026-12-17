import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, type AppModuleOptions } from './app.module.js';
import { Contract } from './contract/contract.js';
import { apiKeyCheck } from './http/api-key.js';
import { apiVersionHeader } from './http/api-version-header.js';
import { requestLog } from './http/request-log.js';
import { createLogger } from './logging.js';
import type { ChannelApiKeys } from './shared/channel.js';
import { systemClock } from './shared/clock.js';
import { systemRandom } from './shared/random.js';

/** Tests may pass a fixed clock and fixed random values. The defaults are the system's. */
export type AppOptions = Pick<AppModuleOptions, 'databaseUrl'> &
  Partial<Pick<AppModuleOptions, 'clock' | 'random'>> & { channelApiKeys: ChannelApiKeys };

/** Builds the whole backend. `main.ts` and the HTTP tests both start it from here. */
export async function createApp({
  databaseUrl,
  channelApiKeys,
  clock = systemClock,
  random = systemRandom,
}: AppOptions): Promise<NestExpressApplication> {
  const contract = new Contract();
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({ databaseUrl, contract, clock, random }),
    { logger: createLogger() },
  );
  app.disable('x-powered-by');
  app.use(apiVersionHeader(contract.version));
  app.use(requestLog(new Logger('HttpRequest')));
  // Before Nest parses the body or routes the request, so no answer comes without a key.
  app.use(apiKeyCheck(contract, channelApiKeys));
  return app;
}
