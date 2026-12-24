import { createApp } from './app.js';
import { readConfig } from './config.js';
import { flushErrorTracker, reportError, startErrorTracker } from './error-tracker.js';
import { createLogger } from './logging.js';

try {
  const config = readConfig(process.env);
  startErrorTracker({ dsn: config.sentryDsn });
  const app = await createApp({
    databaseUrl: config.databaseUrl,
    channelApiKeys: config.channelApiKeys,
  });
  app.enableShutdownHooks();
  await app.listen(config.port, '0.0.0.0');
} catch (error) {
  // A failure to start is a JSON line too, not a bare stack trace.
  createLogger().fatal('The backend failed to start', {
    error: error instanceof Error ? error.message : String(error),
  });
  reportError(error);
  await flushErrorTracker();
  process.exit(1);
}
