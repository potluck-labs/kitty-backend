import * as Sentry from '@sentry/node';
import { stackFrames } from './shared/stack-frames.js';

/**
 * The backend reports unexpected errors to Sentry, on its EU data region. An event follows
 * the Log rule: it names a User or a Placeholder Member only by internal id, never by name,
 * Channel id, Username, or amount. It also holds no Group name, chat title, chat id, or code that
 * lets someone join a Group or link a chat to it. So the SDK collects nothing about people or
 * requests, and `scrubEvent` removes what it collects anyway before an event leaves.
 */
export interface ErrorTrackerOptions {
  /** With none, nothing is sent. */
  dsn: string | undefined;
  /** Tests pass a fake one. The default sends to the DSN. */
  transport?: Sentry.NodeOptions['transport'];
}

/**
 * Collect nothing the SDK can turn off. `satisfies` makes the build fail when an SDK update
 * adds a category, so each new one is decided here before it is collected.
 */
const NO_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  // Lines of our own source code around each frame, which hold no one's data.
  frameContextLines: 5,
} satisfies Sentry.ExhaustiveDataCollection;

/** Starts reporting errors to Sentry, when there is a DSN. Call it once, at startup. */
export function startErrorTracker({ dsn, transport }: ErrorTrackerOptions): void {
  if (dsn === undefined) return;
  Sentry.init({
    dsn,
    ...(transport === undefined ? {} : { transport }),
    dataCollection: NO_DATA_COLLECTION,
    beforeSend: scrubEvent,
  });
}

/** Reports an unexpected error. Does nothing when the tracker has not started. */
export function reportError(error: unknown): void {
  Sentry.captureException(error);
}

/** Waits until the reported errors are sent, such as before the process exits. */
export async function flushErrorTracker(): Promise<void> {
  await Sentry.flush(2_000);
}

/**
 * The contexts the SDK fills in about the trace and the machine the backend runs on. They name
 * no one, so they are the only ones an event keeps.
 */
const MACHINE_CONTEXTS: readonly string[] = [
  'trace',
  'runtime',
  'os',
  'app',
  'device',
  'culture',
  'cloud_resource',
];

/**
 * Removes from an event what can name a person: everything of the request but its method,
 * every user field but the internal User id, each exception's message, and every context but
 * those about the machine. A URL can hold a chat id, which for a private chat is the Telegram
 * id, and a message can quote a request. Breadcrumbs and the transaction name go too, since
 * they can repeat URLs, and so do the event's own message, extra data, and tags, which can
 * hold anything.
 *
 * The SDK reads the frames from the text of a stack, which can hold lines of a message. So every
 * stack of the event goes too, unless `hint` has the reported error and `hasOnlyFrames` is sure
 * of it. The type of each exception always stays.
 */
export function scrubEvent(
  event: Sentry.ErrorEvent,
  hint: Sentry.EventHint = {},
): Sentry.ErrorEvent {
  const scrubbed: Sentry.ErrorEvent = { ...event };
  delete scrubbed.breadcrumbs;
  delete scrubbed.transaction;
  delete scrubbed.message;
  delete scrubbed.logentry;
  delete scrubbed.extra;
  delete scrubbed.tags;
  if (event.contexts !== undefined) {
    scrubbed.contexts = Object.fromEntries(
      Object.entries(event.contexts).filter(([name]) => MACHINE_CONTEXTS.includes(name)),
    );
  }
  if (event.request !== undefined) scrubbed.request = pick(event.request, 'method');
  if (event.user !== undefined) scrubbed.user = pick(event.user, 'id');
  if (event.exception?.values !== undefined) {
    const keepsStacks = hasOnlyFrames(hint.originalException);
    const values = event.exception.values.map((exception) => {
      const kept = { ...exception };
      delete kept.value;
      if (!keepsStacks) delete kept.stacktrace;
      return kept;
    });
    scrubbed.exception = { ...event.exception, values };
  }
  return scrubbed;
}

/**
 * Whether the SDK reads only frames from the stacks of this error and of the errors in it. The SDK
 * skips the first line of a stack and takes any later one for a frame if it looks like one, so the
 * message must be one line and `stackFrames` must know the rest. The errors that an error holds
 * under the keys below become exceptions of the event too, and so do the errors in those. A value
 * that isn't an error has no stack to trust.
 *
 * The log line about a failed request has the frames whenever `stackFrames` gives them, so also for
 * a message with several lines. The log line about a failed start never has them.
 */
function hasOnlyFrames(error: unknown, seen = new Set<object>()): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (seen.has(error)) return true;
  seen.add(error);
  const { message, cause, errors, error: thrown, suppressed } = error as Record<string, unknown>;
  if (stackFrames(error) === undefined || String(message).includes('\n')) return false;
  return [cause, thrown, suppressed, ...(Array.isArray(errors) ? (errors as unknown[]) : [])]
    .filter((inner) => typeof inner === 'object' && inner !== null)
    .every((inner) => hasOnlyFrames(inner, seen));
}

/** Only `key` of `object`, if it is there. */
function pick<T extends object, K extends keyof T>(object: T, key: K): Pick<T, K> {
  return (object[key] === undefined ? {} : { [key]: object[key] }) as Pick<T, K>;
}
