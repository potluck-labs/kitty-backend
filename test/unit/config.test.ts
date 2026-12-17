import { describe, expect, it } from 'vitest';
import { readConfig } from '../../src/config.js';

const KEY = 'a-telegram-channel-api-key-of-32-chars-or-more';
const env = { DATABASE_URL: 'postgres://kitty_app@db/kitty', TELEGRAM_CHANNEL_API_KEY: KEY };

describe('readConfig', () => {
  it("reads the Telegram Channel's API key", () => {
    expect(readConfig(env).channelApiKeys).toEqual({ telegram: KEY });
  });

  it('refuses to start without the key, so no request gets in with an empty one', () => {
    expect(() => readConfig({ ...env, TELEGRAM_CHANNEL_API_KEY: undefined })).toThrow(
      'TELEGRAM_CHANNEL_API_KEY is not set.',
    );
    expect(() => readConfig({ ...env, TELEGRAM_CHANNEL_API_KEY: '' })).toThrow(
      'TELEGRAM_CHANNEL_API_KEY is not set.',
    );
  });

  it('refuses a key shorter than 32 characters, which is too easy to guess', () => {
    expect(() => readConfig({ ...env, TELEGRAM_CHANNEL_API_KEY: 'x'.repeat(31) })).toThrow(
      'TELEGRAM_CHANNEL_API_KEY must be at least 32 characters.',
    );
  });
});
