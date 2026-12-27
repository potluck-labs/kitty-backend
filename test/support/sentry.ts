import type * as Sentry from '@sentry/node';

/** A DSN on Sentry's EU data region. A fake transport never sends to it. */
export const SENTRY_DSN = 'https://abc123@o4500000000000000.ingest.de.sentry.io/4500000000000001';

/** A transport that keeps every envelope the backend hands to Sentry in `sent`, as sent. */
export function fakeSentry(): {
  sent: string[];
  transport: NonNullable<Sentry.NodeOptions['transport']>;
} {
  const sent: string[] = [];
  return {
    sent,
    transport: () => ({
      send: (envelope) => {
        sent.push(JSON.stringify(envelope));
        return Promise.resolve({ statusCode: 200 });
      },
      flush: () => Promise.resolve(true),
    }),
  };
}

/** The error events in what was sent. An envelope is `[headers, [[item headers, item]]]`. */
export function eventsIn(sent: readonly string[]): Sentry.ErrorEvent[] {
  return sent.flatMap((envelope) => {
    const [, items] = JSON.parse(envelope) as [unknown, [{ type: string }, unknown][]];
    return items
      .filter(([headers]) => headers.type === 'event')
      .map(([, event]) => event as Sentry.ErrorEvent);
  });
}
