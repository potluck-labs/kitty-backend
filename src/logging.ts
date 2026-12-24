import { ConsoleLogger } from '@nestjs/common';

/**
 * The backend logs one JSON object per line. A log line names a User only by internal id,
 * never by name, Telegram id, username, or amount. Code must not log those, and these keys
 * are masked in case it does.
 */
export function createLogger(): ConsoleLogger {
  return new ConsoleLogger({
    json: true,
    flattenParams: true,
    // Key names from the channel API contract and its headers.
    redact: [
      'authorization',
      'kitty-actor',
      'kitty-actor-username',
      'username',
      'name',
      'first_name',
      'old_name',
      'new_name',
      'chat_title',
      'amount',
      'balance',
      'opening_balance',
      'share',
      'my_share',
      'total',
    ],
  });
}

/** An error's name for a log line. Not its message, which can quote a value from a request. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
