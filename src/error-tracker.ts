import * as Sentry from '@sentry/node';

/**
 * The backend reports unexpected errors to Sentry, on its EU data region. An event follows
 * the log rule: it names a User only by internal id, never by name, Telegram id, username, or
 * amount. So the SDK collects nothing about people or requests, and `scrubEvent` removes what
 * it collects anyway before an event leaves.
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
 * Removes from an event what can name a person: everything of the request but its method,
 * every user field but the internal User id, and each exception's message. A URL can hold a
 * chat id, which for a private chat is the Telegram id, and a message can quote a request.
 * Breadcrumbs and the transaction name go too, since they can repeat URLs.
 */
export function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  const scrubbed: Sentry.ErrorEvent = { ...event };
  delete scrubbed.breadcrumbs;
  delete scrubbed.transaction;
  if (event.request !== undefined) scrubbed.request = pick(event.request, 'method');
  if (event.user !== undefined) scrubbed.user = pick(event.user, 'id');
  if (event.exception?.values !== undefined) {
    scrubbed.exception = { ...event.exception, values: event.exception.values.map(withoutMessage) };
  }
  return scrubbed;
}

function withoutMessage(exception: Sentry.Exception): Sentry.Exception {
  const kept = { ...exception };
  delete kept.value;
  return kept;
}

/** Only `key` of `object`, if it is there. */
function pick<T extends object, K extends keyof T>(object: T, key: K): Pick<T, K> {
  return (object[key] === undefined ? {} : { [key]: object[key] }) as Pick<T, K>;
}
