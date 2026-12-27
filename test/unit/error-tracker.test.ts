import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  flushErrorTracker,
  reportError,
  scrubEvent,
  startErrorTracker,
} from '../../src/error-tracker.js';
import { eventsIn, fakeSentry, SENTRY_DSN } from '../support/sentry.js';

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

  describe('with an exception', () => {
    const message = 'Could not sign up Zebulonia';
    const event: Sentry.ErrorEvent = {
      type: undefined,
      exception: { values: [{ type: 'Error', value: message, stacktrace: { frames: [] } }] },
    };

    it('keeps its type and stack, but not its message, which can quote a request', () => {
      const { exception } = scrubEvent(event, { originalException: new Error(message) });

      expect(exception?.values).toEqual([{ type: 'Error', stacktrace: { frames: [] } }]);
    });

    it('keeps only its type without the error itself, since the stack can quote its message', () => {
      expect(scrubEvent(event).exception?.values).toEqual([{ type: 'Error' }]);
    });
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

describe('a reported error', () => {
  const { sent, transport } = fakeSentry();

  beforeAll(() => {
    startErrorTracker({ dsn: SENTRY_DSN, transport });
  });

  afterAll(async () => {
    await Sentry.close();
  });

  /** What leaves for Sentry when the backend reports this error. */
  async function sentFor(error: unknown): Promise<string[]> {
    sent.length = 0;
    reportError(error);
    await flushErrorTracker();
    return [...sent];
  }

  /** An error whose message became `message` after its stack was written. */
  function changedTo(message: string): Error {
    const error = new Error(SEVERAL_LINES);
    // Reading the stack writes it, with the message as it is now.
    expect(error.stack).toContain(GROUP_NAME);
    error.message = message;
    return error;
  }

  function withErrorAndSuppressed(): Error {
    const outer = new Error('Could not close the connection');
    return Object.assign(outer, { error: new Error('Closed'), suppressed: changedTo('') });
  }

  function withItselfAsCause(): Error {
    const error = changedTo('');
    error.cause = error;
    return error;
  }

  it.each([
    { what: 'a message with several lines', error: () => new Error(SEVERAL_LINES) },
    { what: 'a message that changed', error: () => changedTo('Could not link') },
    { what: 'a message that was emptied', error: () => changedTo('') },
    {
      what: 'a message that was cut to its first line',
      error: () => changedTo('Could not link the chat'),
    },
    {
      what: 'the cause of its cause',
      error: () => new Error('Outer', { cause: new Error('Middle', { cause: changedTo('') }) }),
    },
    {
      what: 'one of the errors of an AggregateError',
      error: () => new AggregateError([new Error('First'), changedTo('')], 'Several failed'),
    },
    {
      what: 'the cause of one of the errors of an AggregateError',
      error: () => new AggregateError([new Error('First', { cause: changedTo('') })], 'Failed'),
    },
    { what: 'an error that another one suppressed', error: withErrorAndSuppressed },
    { what: 'an error that is its own cause', error: withItselfAsCause },
    { what: 'an error inside a thrown object', error: () => ({ reason: changedTo('') }) },
  ])('sends no line of a message as a frame for $what', async ({ error }) => {
    const envelopes = await sentFor(error());

    expect(eventsIn(envelopes)).toHaveLength(1);
    expect(envelopes.join('\n')).not.toContain(GROUP_NAME);
  });

  it('sends the frames of an error with one line, and of its cause', async () => {
    const envelopes = await sentFor(new Error('Outer', { cause: new TypeError('Inner') }));

    const thisFile = expect.stringContaining('error-tracker.test') as string;
    const frames = expect.arrayContaining([
      expect.objectContaining({ filename: thisFile }),
    ]) as Sentry.StackFrame[];
    expect(eventsIn(envelopes).map(({ exception }) => exception?.values)).toEqual([
      [
        expect.objectContaining({ type: 'TypeError', stacktrace: { frames } }),
        expect.objectContaining({ type: 'Error', stacktrace: { frames } }),
      ],
    ]);
  });
});

describe('startErrorTracker', () => {
  it('sends nothing when no DSN is set', async () => {
    const { sent, transport } = fakeSentry();

    startErrorTracker({ dsn: undefined, transport });
    reportError(new Error('Something broke'));
    await flushErrorTracker();

    expect(Sentry.getClient()).toBeUndefined();
    expect(sent).toEqual([]);
  });
});
