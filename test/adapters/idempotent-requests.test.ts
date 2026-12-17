import { createHash } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { Contract } from '../../src/contract/contract.js';
import type { HttpResponse } from '../../src/http/http-response.js';
import { type IdempotentRequest, IdempotentRequests } from '../../src/http/idempotent-requests.js';
import { RequestInProgress } from '../../src/http/problems.js';
import { ValidationFailed } from '../../src/shared/refusals.js';
import { systemRandom } from '../../src/shared/random.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

const START = new Date('2026-12-17T12:00:00Z');
const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

/** The stored-response store, logged in as `kitty_app`, with a clock the tests move. */
describe('idempotent requests against Postgres', () => {
  let postgres: StartedPostgreSqlContainer;
  let moduleRef: TestingModule;
  let requests: IdempotentRequests;
  let now = START;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          databaseUrl: await appDatabaseUrl(postgres),
          contract: new Contract(),
          clock: { now: () => new Date(now) },
          random: systemRandom,
        }),
      ],
    }).compile();
    await moduleRef.init();
    requests = moduleRef.get(IdempotentRequests, { strict: false });
  });

  afterAll(async () => {
    await moduleRef.close();
    await postgres.stop();
  });

  let nextKey = 1;

  /** A request with a key no other test uses. */
  function newRequest(): IdempotentRequest {
    return {
      channel: 'telegram',
      key: `tg:upd:${nextKey++}`,
      fingerprint: createHash('sha256').update('POST /v1/users').digest(),
    };
  }

  /** Work that counts its runs and answers `201` with the run's number. */
  function countedWork(): { runs: () => number; work: () => Promise<HttpResponse> } {
    let runs = 0;
    return {
      runs: () => runs,
      work: () => {
        runs++;
        return Promise.resolve(created(`{"run":${runs}}`));
      },
    };
  }

  function created(body: string): HttpResponse {
    return { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' }, body };
  }

  it('replays the stored response to a retry without running the work again', async () => {
    const request = newRequest();
    const { runs, work } = countedWork();

    const first = await requests.run(request, work);
    const retry = await requests.run(request, work);

    expect(retry).toEqual(first);
    expect(runs()).toBe(1);
  });

  it('stores a 4xx, so a retry gets the same refusal without running the work', async () => {
    const request = newRequest();
    const refusal = new ValidationFailed([{ field: 'notice_version', code: 'outdated' }]);
    const { runs, work } = countedWork();

    await expect(requests.run(request, () => Promise.reject(refusal))).rejects.toBe(refusal);
    const retry = await requests.run(request, work);

    expect(retry.status).toBe(422);
    expect(JSON.parse(retry.body)).toMatchObject({ code: 'validation_failed' });
    expect(runs()).toBe(0);
  });

  it('does not store a 5xx, so a retry runs the work again', async () => {
    const request = newRequest();
    const failure = new Error('The database went away.');
    const { runs, work } = countedWork();

    await expect(requests.run(request, () => Promise.reject(failure))).rejects.toBe(failure);
    const retry = await requests.run(request, work);

    expect(retry).toEqual(created('{"run":1}'));
    expect(runs()).toBe(1);
  });

  it('frees a key stuck in progress after the timeout, and the stuck request can no longer commit', async () => {
    const request = newRequest();
    let finishStuck: (response: HttpResponse) => void = () => undefined;
    const stuck = requests.run(
      request,
      () => new Promise<HttpResponse>((resolve) => (finishStuck = resolve)),
    );
    const { runs, work } = countedWork();

    now = new Date(START.getTime() + 59 * SECOND);
    await expect(requests.run(request, work)).rejects.toBeInstanceOf(RequestInProgress);
    now = new Date(START.getTime() + 61 * SECOND);
    const retry = await requests.run(request, work);
    finishStuck(created('{"stuck":true}'));

    expect(retry).toEqual(created('{"run":1}'));
    await expect(stuck).rejects.toThrow('took over');
    expect(await requests.run(request, work)).toEqual(retry);
    expect(runs()).toBe(1);
    now = START;
  });

  it('cleans up the stored responses older than 48 hours and keeps the newer ones', async () => {
    const old = newRequest();
    const recent = newRequest();
    now = new Date(START.getTime() - 49 * HOUR);
    await requests.run(old, countedWork().work);
    now = new Date(START.getTime() - 47 * HOUR);
    await requests.run(recent, countedWork().work);
    now = START;

    expect(await requests.deleteExpired(START)).toBe(1);

    const oldRetry = countedWork();
    const recentRetry = countedWork();
    await requests.run(old, oldRetry.work);
    await requests.run(recent, recentRetry.work);
    expect(oldRetry.runs()).toBe(1);
    expect(recentRetry.runs()).toBe(0);
  });
});
