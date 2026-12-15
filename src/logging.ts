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
    redact: [
      'authorization',
      'kitty-actor',
      'kitty-actor-username',
      'telegram_id',
      'username',
      'name',
      'amount',
    ],
  });
}
