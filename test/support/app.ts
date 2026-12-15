import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp, type AppOptions } from '../../src/app.js';

/** The whole backend, as `main.ts` builds it, ready for HTTP requests. */
export async function startApp(options: AppOptions): Promise<NestExpressApplication> {
  const app = await createApp(options);
  await app.init();
  return app;
}
