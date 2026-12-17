import type { ChannelApiKeys } from './shared/channel.js';

export interface Config {
  port: number;
  databaseUrl: string;
  channelApiKeys: ChannelApiKeys;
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
