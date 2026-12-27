import { ConsoleLogger } from '@nestjs/common';

/**
 * The backend logs one JSON object per line. By the Log rule, a line names a User or a
 * Placeholder Member only by internal id, never by name, Channel id, Username, or amount. It also
 * holds:
 *
 * - no free text a User typed, such as a Merchant or a Note, no Account, Category, or Group name,
 *   and no time zone, because those can say a lot about a person and their money
 * - no chat's title or id in its Channel. The id of a private chat is the person's own Channel id
 * - no Invite code, Claim code, or Link code. A code lets someone into a Group, so it is a secret
 *
 * Code must not log any of these, and the keys below are masked in case it does. That also masks
 * the `code` and `title` of a problem, or the `code` of a Postgres error, which are harmless.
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
      // Holds a chat id: `tg:<chat_id>:<message_id>`.
      'idempotency-key',
      'external_id',
      'username',
      'name',
      'first_name',
      'last_initial',
      'old_name',
      'new_name',
      'title',
      'chat_title',
      'chat_id',
      'new_chat_id',
      'origin_chat_id',
      'external_chat_id',
      'code',
      'invite_code',
      'link_code',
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
