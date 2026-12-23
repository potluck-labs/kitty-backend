import type { ChannelApiKeys } from './shared/channel.js';

export interface Config {
  port: number;
  databaseUrl: string;
  channelApiKeys: ChannelApiKeys;
  /** Where errors go. With none, nothing is sent to Sentry. */
  sentryDsn: string | undefined;
}

/** A shorter Channel API key is too easy to guess. */
const MIN_API_KEY_LENGTH = 32;

/** Reads the backend's settings from the environment, and fails at startup if one is wrong. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl === '') {
    throw new Error('DATABASE_URL is not set.');
  }
  const port = Number(env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT is not a port number: ${env.PORT ?? ''}`);
  }
  return {
    port,
    databaseUrl,
    channelApiKeys: { telegram: readApiKey(env, 'TELEGRAM_CHANNEL_API_KEY') },
    sentryDsn: readSentryDsn(env),
  };
}

/** A Channel API key comes from a secret, never from the repo. */
function readApiKey(env: NodeJS.ProcessEnv, name: string): string {
  const key = env[name];
  if (key === undefined || key === '') throw new Error(`${name} is not set.`);
  if (key.length < MIN_API_KEY_LENGTH) {
    throw new Error(`${name} must be at least ${MIN_API_KEY_LENGTH} characters.`);
  }
  return key;
}

/** Sentry's EU data region, where the DSN of every project on it points. */
const SENTRY_EU_INGEST_HOST = 'ingest.de.sentry.io';

/**
 * The Sentry DSN comes from a secret. It must point at the EU data region, so that error
 * reports don't move personal data out of the EU.
 */
function readSentryDsn(env: NodeJS.ProcessEnv): string | undefined {
  const dsn = env.SENTRY_DSN;
  if (dsn === undefined || dsn === '') return undefined;
  const host = URL.parse(dsn)?.hostname;
  if (host === undefined || !host.endsWith(`.${SENTRY_EU_INGEST_HOST}`)) {
    throw new Error(`SENTRY_DSN must be on Sentry's EU data region, ${SENTRY_EU_INGEST_HOST}.`);
  }
  return dsn;
}
