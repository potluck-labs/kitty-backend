import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

  describe('the Sentry DSN', () => {
    const EU_DSN = 'https://abc123@o4500000000000000.ingest.de.sentry.io/4500000000000001';

    it('is read from SENTRY_DSN', () => {
      expect(readConfig({ ...env, SENTRY_DSN: EU_DSN }).sentryDsn).toBe(EU_DSN);
    });

    it('is left out when SENTRY_DSN is not set or empty, so nothing goes to Sentry', () => {
      expect(readConfig(env).sentryDsn).toBeUndefined();
      expect(readConfig({ ...env, SENTRY_DSN: '' }).sentryDsn).toBeUndefined();
    });

    it("refuses a DSN outside Sentry's EU data region, so errors stay in the EU", () => {
      const usDsn = 'https://abc123@o4500000000000000.ingest.us.sentry.io/4500000000000001';

      expect(() => readConfig({ ...env, SENTRY_DSN: usDsn })).toThrow(
        "SENTRY_DSN must be on Sentry's EU data region, ingest.de.sentry.io.",
      );
      expect(() => readConfig({ ...env, SENTRY_DSN: 'not a url' })).toThrow(
        "SENTRY_DSN must be on Sentry's EU data region, ingest.de.sentry.io.",
      );
    });
  });

  // In production, Compose mounts each secret as a file, and NAME_FILE names it (deploy/compose.yaml).
  describe('a secret from a file', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'kitty-config-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    function secretFile(name: string, contents: string): string {
      const path = join(dir, name);
      writeFileSync(path, contents);
      return path;
    }

    it('is read from the file NAME_FILE names, without its final newline', () => {
      const config = readConfig({
        DATABASE_URL_FILE: secretFile('database_url', 'postgres://kitty_app:pw@postgres/kitty\n'),
        TELEGRAM_CHANNEL_API_KEY_FILE: secretFile('telegram', KEY),
      });

      expect(config.databaseUrl).toBe('postgres://kitty_app:pw@postgres/kitty');
      expect(config.channelApiKeys).toEqual({ telegram: KEY });
    });

    it('refuses NAME and NAME_FILE together, since either could be the stale one', () => {
      const both = { ...env, DATABASE_URL_FILE: secretFile('database_url', 'postgres://x') };

      expect(() => readConfig(both)).toThrow('Set DATABASE_URL or DATABASE_URL_FILE, not both.');
    });

    it('names the setting, and not the contents, when the file cannot be read', () => {
      const missing = { ...env, SENTRY_DSN_FILE: join(dir, 'missing') };

      expect(() => readConfig(missing)).toThrow(
        `SENTRY_DSN_FILE names a file that cannot be read: ${join(dir, 'missing')}`,
      );
    });
  });
});
