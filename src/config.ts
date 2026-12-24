import { readFileSync } from 'node:fs';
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
  const databaseUrl = readSecret(env, 'DATABASE_URL');
  if (databaseUrl === undefined) {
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
  const key = readSecret(env, name);
  if (key === undefined) throw new Error(`${name} is not set.`);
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
  const dsn = readSecret(env, 'SENTRY_DSN');
  if (dsn === undefined) return undefined;
  const host = URL.parse(dsn)?.hostname;
  if (host === undefined || !host.endsWith(`.${SENTRY_EU_INGEST_HOST}`)) {
    throw new Error(`SENTRY_DSN must be on Sentry's EU data region, ${SENTRY_EU_INGEST_HOST}.`);
  }
  return dsn;
}

/** An empty setting counts as not set. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

/**
 * Reads a secret setting from NAME, or from the file NAME_FILE names. In production, Compose
 * mounts each secret as a file (deploy/compose.yaml), so no secret sits in the environment. An
 * empty value, or an empty file, counts as not set.
 */
function readSecret(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const fileSetting = `${name}_FILE`;
  const path = nonEmpty(env[fileSetting]);
  const value = nonEmpty(env[name]);
  if (path === undefined) return value;
  if (value !== undefined) throw new Error(`Set ${name} or ${fileSetting}, not both.`);
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`${fileSetting} names a file that cannot be read: ${path}`);
  }
  return nonEmpty(contents.replace(/\r?\n$/, ''));
}
