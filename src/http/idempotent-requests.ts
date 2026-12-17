import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ExpressionBuilder } from 'kysely';
import type { Database } from '../database/database.js';
import { CurrentDatabase } from '../database/transactions.js';
import { errorName } from '../logging.js';
import type { Channel } from '../shared/channel.js';
import { CLOCK, type Clock } from '../shared/clock.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../shared/unit-of-work.js';
import type { HttpResponse } from './http-response.js';
import { problemResponse } from './problem.filter.js';
import { IdempotencyKeyReused, RequestInProgress } from './problems.js';

/**
 * How long a key stays in progress before another request may take it over. A request that
 * crashed leaves its key in progress, and no request runs this long, so after the timeout the
 * key is free again. Even when one does, it can't commit once its key is taken over.
 */
const IN_PROGRESS_TIMEOUT_MS = 60_000;

/**
 * How long a stored response is kept (the `idempotent_responses` migration): Telegram
 * redelivers an update for up to 24 hours, and personal data in a body is gone within two days.
 */
const RETENTION_MS = 48 * 60 * 60 * 1000;

/** A request with an `Idempotency-Key`. Keys are scoped to the calling Channel. */
export interface IdempotentRequest {
  channel: Channel;
  key: string;
  /** A SHA-256 hash of what makes it the same request: method, path, `Kitty-Actor`, and body. */
  fingerprint: Buffer;
}

/**
 * A key that a request has marked in progress. `heldSince` is the row's `created_at` and tells
 * this request's hold from that of a request that took the key over after the timeout.
 */
interface HeldKey {
  request: IdempotentRequest;
  heldSince: Date;
}

/**
 * Runs each request with an `Idempotency-Key` once, and answers a retry with the stored
 * response, in `idempotent_responses`.
 *
 * A request first marks its key in progress in its own short database transaction, so a second
 * request with the key sees it in progress instead of waiting. Its writes and its stored
 * response then commit in one database transaction, so a crash leaves both or neither. Neither
 * means the key stays in progress until `IN_PROGRESS_TIMEOUT_MS`, and the retry after that runs
 * the request again.
 */
@Injectable()
export class IdempotentRequests {
  private readonly logger = new Logger(IdempotentRequests.name);

  constructor(
    private readonly database: CurrentDatabase,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * The response to the request. The first time, `work` runs and its response is stored. A
   * retry gets the stored one and `work` doesn't run.
   *
   * When `work` throws, the error is thrown on. Its response is stored if it is a 4xx, so a
   * retry gets the same refusal. A 5xx is not stored, and the key is freed for a retry.
   *
   * Throws `RequestInProgress` while another request holds the key, and
   * `IdempotencyKeyReused` when the key came with a different request.
   *
   * @param work Runs the request and returns its successful response.
   */
  async run(request: IdempotentRequest, work: () => Promise<HttpResponse>): Promise<HttpResponse> {
    let held = await this.hold(request);
    if (held === undefined) {
      const stored = await this.storedResponse(request);
      if (stored !== undefined) return stored;
      // The request that held the key failed with a 5xx and freed it just now.
      held = await this.hold(request);
      if (held === undefined) throw new RequestInProgress();
    }
    const key = held;

    try {
      return await this.unitOfWork.allOrNothing(async () => {
        const response = await work();
        if (!(await this.store(key, response))) {
          // Undoes the writes, because the request that took the key over runs them again.
          throw new Error('Another request took over the Idempotency-Key after the timeout.');
        }
        return response;
      });
    } catch (error) {
      await this.settleFailure(key, problemResponse(error));
      throw error;
    }
  }

  /** Deletes the stored responses older than `RETENTION_MS`. Returns how many it deleted. */
  async deleteExpired(now: Date): Promise<number> {
    const result = await this.database
      .get()
      .deleteFrom('idempotent_responses')
      .where('created_at', '<', new Date(now.getTime() - RETENTION_MS))
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  /**
   * Marks the key in progress, unless a row has it. A row left in progress for longer than the
   * timeout is taken over. Returns the held key, or undefined when another row has it.
   */
  private async hold(request: IdempotentRequest): Promise<HeldKey | undefined> {
    const heldSince = this.clock.now();
    const staleBefore = new Date(heldSince.getTime() - IN_PROGRESS_TIMEOUT_MS);
    const held = await this.database
      .get()
      .insertInto('idempotent_responses')
      .values({
        channel: request.channel,
        idempotency_key: request.key,
        fingerprint: request.fingerprint,
        state: 'in_progress',
        created_at: heldSince,
      })
      .onConflict((conflict) =>
        conflict
          .columns(['channel', 'idempotency_key'])
          .doUpdateSet((update) => ({
            fingerprint: update.ref('excluded.fingerprint'),
            created_at: update.ref('excluded.created_at'),
          }))
          .where('idempotent_responses.state', '=', 'in_progress')
          .where('idempotent_responses.created_at', '<', staleBefore),
      )
      .returning('state')
      .executeTakeFirst();
    return held === undefined ? undefined : { request, heldSince };
  }

  /**
   * The response stored for the key, or undefined when no row has the key. Throws when there is
   * a row but nothing to replay.
   */
  private async storedResponse(request: IdempotentRequest): Promise<HttpResponse | undefined> {
    const row = await this.database
      .get()
      .selectFrom('idempotent_responses')
      .select(['fingerprint', 'state', 'status', 'headers', 'body'])
      .where('channel', '=', request.channel)
      .where('idempotency_key', '=', request.key)
      .executeTakeFirst();
    if (row === undefined) return undefined;
    if (row.state === 'in_progress') throw new RequestInProgress();
    if (!row.fingerprint.equals(request.fingerprint)) throw new IdempotencyKeyReused();
    // The table's check holds these when the state is `done`.
    if (row.status === null || row.headers === null || row.body === null) {
      throw new Error('A done idempotent response has no status, headers, or body.');
    }
    return { status: row.status, headers: row.headers as Record<string, string>, body: row.body };
  }

  /** Stores the response, if the request still holds the key. Returns whether it did. */
  private async store(key: HeldKey, { status, headers, body }: HttpResponse): Promise<boolean> {
    const result = await this.database
      .get()
      .updateTable('idempotent_responses')
      .set({ state: 'done', status, headers: { ...headers }, body })
      .where(heldRow(key))
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  /**
   * After `work` threw and its writes are undone: stores a 4xx, and frees the key after a 5xx.
   * If this fails, the key stays in progress until the timeout, which is safe, so the error
   * from `work` is the one thrown on.
   */
  private async settleFailure(key: HeldKey, response: HttpResponse): Promise<void> {
    try {
      if (response.status < 500) {
        await this.store(key, response);
        return;
      }
      await this.database.get().deleteFrom('idempotent_responses').where(heldRow(key)).execute();
    } catch (error) {
      this.logger.warn('Could not settle a failed idempotent request', {
        error: errorName(error),
      });
    }
  }
}

/** The row of a held key, while the request still holds it. */
function heldRow({ request, heldSince }: HeldKey) {
  return (row: ExpressionBuilder<Database, 'idempotent_responses'>) =>
    row.and([
      row('channel', '=', request.channel),
      row('idempotency_key', '=', request.key),
      row('state', '=', 'in_progress'),
      row('created_at', '=', heldSince),
    ]);
}
