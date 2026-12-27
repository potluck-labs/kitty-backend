import * as Sentry from '@sentry/node';
import { afterEach, describe, expect, it } from 'vitest';
import {
  flushErrorTracker,
  reportError,
  scrubEvent,
  startErrorTracker,
} from '../../src/error-tracker.js';

const USER_ID = '01890a5d-ac96-774b-bcce-b302099a8057';
/** Up here, because an event holds the lines of source code around each frame. */
const GROUP_NAME = 'Gezelligheim';
const SEVERAL_LINES = `Could not link the chat\n    at ${GROUP_NAME} (chat.ts:1:1)\nor at ${GROUP_NAME}`;

describe('scrubEvent', () => {
  it('keeps only the internal User id of the user', () => {
    const event = scrubEvent({
      type: undefined,
      user: {
        id: USER_ID,
        username: 'quokka_zebulon',
        email: 'z@example.com',
        ip_address: '1.2.3.4',
      },
    });

    expect(event.user).toEqual({ id: USER_ID });
  });

  it("keeps only the request's method: no URL, query string, headers, cookies, or body", () => {
    const event = scrubEvent({
      type: undefined,
      request: {
        method: 'POST',
        url: 'http://backend/v1/chats/7319024586/transactions?who=quokka_zebulon',
        query_string: 'who=quokka_zebulon',
        headers: { 'kitty-actor': '7319024586' },
        cookies: { session: 'quokka_zebulon' },
        data: '{"first_name":"Zebulonia"}',
        env: { REMOTE_ADDR: '1.2.3.4' },
      },
    });

    expect(event.request).toEqual({ method: 'POST' });
  });

  it("keeps an exception's type and stack, but not its message, which can quote a request", () => {
    const event = scrubEvent({
      type: undefined,
      exception: {
        values: [
          { type: 'Error', value: 'Could not sign up Zebulonia', stacktrace: { frames: [] } },
        ],
      },
    });

    expect(event.exception?.values).toEqual([{ type: 'Error', stacktrace: { frames: [] } }]);
  });

  it('drops the message, log entry, extra data, and tags, which can quote anything', () => {
    const event = scrubEvent({
      type: undefined,
      message: 'Could not sign up Zebulonia',
      logentry: { message: 'Could not sign up %s', params: ['Zebulonia'] },
      extra: { firstName: 'Zebulonia' },
      tags: { username: 'quokka_zebulon' },
    });

    expect(event).toEqual({ type: undefined });
  });

  it('keeps only the contexts that describe the machine, not a person', () => {
    const machine = {
      trace: { trace_id: '0af7651916cd43dd8448eb211c80319c', span_id: 'b7ad6b7169203331' },
      runtime: { name: 'node', version: 'v24.13.0' },
      os: { name: 'Linux', version: '6.8.0' },
      app: { app_start_time: '2026-12-21T09:00:00.000Z' },
      device: { arch: 'x64', processor_count: 4 },
      culture: { locale: 'en-US', timezone: 'Europe/Berlin' },
      cloud_resource: { 'cloud.provider': 'hetzner' },
    };
    const event = scrubEvent({
      type: undefined,
      contexts: { ...machine, person: { telegramId: '7319024586' } },
    });

    expect(event.contexts).toEqual(machine);
  });
});

describe('startErrorTracker', () => {
  afterEach(async () => {
    await Sentry.close();
  });

  it('sends no line of a message as a frame of the stack', async () => {
    const sent: string[] = [];
    startErrorTracker({
      dsn: 'https://abc123@o4500000000000000.ingest.de.sentry.io/4500000000000001',
      transport: () => ({
        send: (envelope) => {
          sent.push(JSON.stringify(envelope));
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
    });

    reportError(new Error(SEVERAL_LINES));
    await flushErrorTracker();

    expect(sent.join('\n')).toContain('"type":"Error"');
    expect(sent.join('\n')).not.toContain(GROUP_NAME);
  });

  it('sends nothing when no DSN is set', async () => {
    const sent: unknown[] = [];

    startErrorTracker({
      dsn: undefined,
      transport: () => ({
        send: (envelope) => {
          sent.push(envelope);
          return Promise.resolve({ statusCode: 200 });
        },
        flush: () => Promise.resolve(true),
      }),
    });
    reportError(new Error('Something broke'));
    await flushErrorTracker();

    expect(Sentry.getClient()).toBeUndefined();
    expect(sent).toEqual([]);
  });
});
