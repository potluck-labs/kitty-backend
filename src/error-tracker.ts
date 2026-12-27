import * as Sentry from '@sentry/node';

/**
 * The backend reports unexpected errors to Sentry, on its EU data region. An event follows
 * the Log rule: it names a User or a Placeholder Member only by internal id, never by name,
 * Channel id, Username, or amount. It also holds no Group name, chat title, chat id, or code that
 * lets someone into a Group. So the SDK collects nothing about people or requests, and `scrubEvent`
 * removes what it collects anyway before an event leaves.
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
 */
export function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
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
    scrubbed.exception = { ...event.exception, values: event.exception.values.map(withoutMessage) };
  }
  return scrubbed;
}

/**
 * The SDK reads the frames from the text of the stack, which begins with the message. It can take a
 * later line of the message for a frame, so the stack of a message with several lines goes too. The
 * log line about the error still has its frames.
 */
function withoutMessage(exception: Sentry.Exception): Sentry.Exception {
  const kept = { ...exception };
  if (exception.value?.includes('\n')) delete kept.stacktrace;
  delete kept.value;
  return kept;
}

/** Only `key` of `object`, if it is there. */
function pick<T extends object, K extends keyof T>(object: T, key: K): Pick<T, K> {
  return (object[key] === undefined ? {} : { [key]: object[key] }) as Pick<T, K>;
}
