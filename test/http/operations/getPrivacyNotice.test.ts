import { createHash } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callOperation } from '../../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../../support/app.js';

/**
 * Privacy notice version 1 as posted on kitty-backend issue 6, which copies `docs/privacy-notice/v1.md`
 * from `kitty` at 65d3a71. The ticket gives its length, and the hash is of the ticket's text.
 */
const NOTICE_V1 = {
  length: 1578,
  sha256: 'e617da10eeda26e4e80290a71feeb62f0634803f9c6f4327aa881a7bf0e4d590',
};

const authorized = { Authorization: `Bearer ${TEST_CHANNEL_API_KEY}` };

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// These tests make no database query, so they need no Postgres.
describe('GET /v1/privacy-notice', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startApp({ databaseUrl: 'postgres://nobody@127.0.0.1:1/none' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns notice version 1 and its Markdown word for word, with no Kitty-Actor', async () => {
    const response = await callOperation(app, 'getPrivacyNotice');

    const body = response.body as { version: number; markdown: string };
    expect(response.status).toBe(200);
    expect(body.version).toBe(1);
    expect(body.markdown.length).toBe(NOTICE_V1.length);
    expect(sha256(body.markdown)).toBe(NOTICE_V1.sha256);
  });

  describe('refuses a request without the right API key with 401 invalid_api_key', () => {
    it.each([
      ['no Authorization header', {}],
      ['a wrong key', { Authorization: 'Bearer not-the-channel-api-key' }],
      ['the right key without the Bearer scheme', { Authorization: TEST_CHANNEL_API_KEY }],
      ['the right key with another scheme', { Authorization: `Basic ${TEST_CHANNEL_API_KEY}` }],
    ])('%s', async (_case, headers: Record<string, string>) => {
      const response = await callOperation(app, 'getPrivacyNotice', { headers });

      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
    });
  });

  describe("refuses a request that doesn't match the contract with 400 invalid_request", () => {
    it('a query parameter the operation does not have', async () => {
      const response = await callOperation(app, 'getPrivacyNotice', { query: { version: '1' } });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    });

    it('a body, which the operation does not take', async () => {
      const response = await callOperation(app, 'getPrivacyNotice', {
        headers: { ...authorized, 'Content-Type': 'application/json' },
        body: { version: 1 },
      });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    });

    it('a body that is not JSON, without quoting it back', async () => {
      const response = await callOperation(app, 'getPrivacyNotice', {
        headers: { ...authorized, 'Content-Type': 'application/json' },
        body: '{"first_name": "Ana',
      });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
      expect(response.text).not.toContain('Ana');
    });
  });

  describe('checks the API key first, so a caller without it learns nothing else', () => {
    it.each([
      ['a query parameter the operation does not have', { query: { version: '1' }, headers: {} }],
      [
        'a body that is not JSON',
        { headers: { 'Content-Type': 'application/json' }, body: '{"first_name": "Ana' },
      ],
    ])('%s', async (_case, request) => {
      const response = await callOperation(app, 'getPrivacyNotice', request);

      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ code: 'invalid_api_key' });
    });
  });
});
