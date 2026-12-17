import { Inject, Injectable, Logger } from '@nestjs/common';
import { CurrentDatabase } from '../database/transactions.js';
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
export const IN_PROGRESS_TIMEOUT_MS = 60_000;

/**
 * How long a stored response is kept (the `idempotent_responses` migration): Telegram
 * redelivers an update for up to 24 hours, and personal data in a body is gone within two days.
 */
export const RETENTION_MS = 48 * 60 * 60 * 1000;

/** A request with an `Idempotency-Key`. Keys are scoped to the calling Channel. */
export interface IdempotentRequest {
  channel: Channel;
  key: string;
  /** A SHA-256 hash of what makes it the same request: method, path, `Kitty-Actor`, and body. */
  fingerprint: Buffer;
}

/**
 * Runs each request with an `Idempotency-Key` once, and answers a retry with the stored
 * response, in `idempotent_responses`.
 *
 * A request first claims its key in its own short transaction, so a second request with the
 * key sees it in progress instead of waiting. Its writes and its stored response then commit in
 * one transaction, so a crash leaves both or neither. Neither means the key stays in progress
 * until `IN_PROGRESS_TIMEOUT_MS`, and the retry after that runs the request again.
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
    const claimedAt = this.clock.now();
    if (!(await this.claim(request, claimedAt))) return this.storedResponse(request);

    try {
      return await this.unitOfWork.allOrNothing(async () => {
        const response = await work();
        if (!(await this.store(request, claimedAt, response))) {
          // Undoes the writes, because the request that took the key over runs them again.
          throw new Error('Another request took over the Idempotency-Key after the timeout.');
        }
        return response;
      });
    } catch (error) {
      await this.settleFailure(request, claimedAt, problemResponse(error));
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
   * Marks the key in progress, unless a row holds it. A row left in progress for longer than
   * the timeout is taken over. Returns whether the request now holds the key.
   */
  private async claim(request: IdempotentRequest, claimedAt: Date): Promise<boolean> {
    const staleBefore = new Date(claimedAt.getTime() - IN_PROGRESS_TIMEOUT_MS);
    const claimed = await this.database
      .get()
      .insertInto('idempotent_responses')
      .values({
        channel: request.channel,
        idempotency_key: request.key,
        fingerprint: request.fingerprint,
        state: 'in_progress',
        created_at: claimedAt,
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
    return claimed !== undefined;
  }

  /** The response stored for the key, or why there is none to replay. */
  private async storedResponse(request: IdempotentRequest): Promise<HttpResponse> {
    const row = await this.database
      .get()
      .selectFrom('idempotent_responses')
      .select(['fingerprint', 'state', 'status', 'headers', 'body'])
      .where('channel', '=', request.channel)
      .where('idempotency_key', '=', request.key)
      .executeTakeFirst();
    // No row: the request that held the key failed with a 5xx just now, and a retry runs again.
    if (row === undefined || row.state === 'in_progress') throw new RequestInProgress();
    if (!row.fingerprint.equals(request.fingerprint)) throw new IdempotencyKeyReused();
    // The table's check holds these when the state is `done`.
    if (row.status === null || row.headers === null || row.body === null) {
      throw new Error('A done idempotent response has no status, headers, or body.');
    }
    return { status: row.status, headers: row.headers as Record<string, string>, body: row.body };
  }

  /** Stores the response, if the request still holds the key. Returns whether it did. */
  private async store(
    request: IdempotentRequest,
    claimedAt: Date,
    { status, headers, body }: HttpResponse,
  ): Promise<boolean> {
    const result = await this.database
      .get()
      .updateTable('idempotent_responses')
      .set({ state: 'done', status, headers: { ...headers }, body })
      .where('channel', '=', request.channel)
      .where('idempotency_key', '=', request.key)
      .where('state', '=', 'in_progress')
      .where('created_at', '=', claimedAt)
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  /**
   * After `work` threw and its writes are undone: stores a 4xx, and frees the key after a 5xx.
   * If this fails, the key stays in progress until the timeout, which is safe, so the error
   * from `work` is the one thrown on.
   */
  private async settleFailure(
    request: IdempotentRequest,
    claimedAt: Date,
    response: HttpResponse,
  ): Promise<void> {
    try {
      if (response.status < 500) {
        await this.store(request, claimedAt, response);
        return;
      }
      await this.database
        .get()
        .deleteFrom('idempotent_responses')
        .where('channel', '=', request.channel)
        .where('idempotency_key', '=', request.key)
        .where('state', '=', 'in_progress')
        .where('created_at', '=', claimedAt)
        .execute();
    } catch (error) {
      this.logger.warn('Could not settle a failed idempotent request', {
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }
}
