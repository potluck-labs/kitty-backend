import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp, type AppOptions } from '../../src/app.js';
import { TEST_CHANNEL_API_KEY } from './channel-api-key.js';

export { TEST_CHANNEL_API_KEY };

/** The whole backend, as `main.ts` builds it, ready for HTTP requests. */
export async function startApp(
  options: Omit<AppOptions, 'channelApiKeys'> & Partial<Pick<AppOptions, 'channelApiKeys'>>,
): Promise<NestExpressApplication> {
  const app = await createApp({ channelApiKeys: { telegram: TEST_CHANNEL_API_KEY }, ...options });
  await app.init();
  return app;
}
