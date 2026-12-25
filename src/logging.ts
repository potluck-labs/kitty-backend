import { ConsoleLogger } from '@nestjs/common';

/**
 * The backend logs one JSON object per line. By the Log rule, a line names a User only by
 * internal id, never by name, Channel id, Username, or amount. It also holds no free text a User
 * typed, such as a Merchant or a Note, no Account or Category name, and no time zone, because those
 * can say a lot about a person and their money. Code must not log any of these, and the keys below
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
      'merchant',
      'note',
      'time_zone',
    ],
  });
}

/** An error's name for a log line. Not its message, which can quote a value from a request. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
