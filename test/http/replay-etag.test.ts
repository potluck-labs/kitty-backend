import { Controller, HttpCode, Module, Post, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Response } from 'express';
import supertest from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { CurrentDatabase } from '../../src/database/transactions.js';
import { apiKeyCheck } from '../../src/http/api-key.js';
import { apiVersionHeader } from '../../src/http/api-version-header.js';
import { createLogger } from '../../src/logging.js';
import { systemClock } from '../../src/shared/clock.js';
import { systemRandom } from '../../src/shared/random.js';
import { NotFound } from '../../src/shared/refusals.js';
import { headersFor, newActor } from '../support/actors.js';
import { callOperation } from '../support/api.js';
import { TEST_CHANNEL_API_KEY } from '../support/channel-api-key.js';
import { contract } from '../support/contract.js';
import { uuidv7 } from '../support/ids.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/** What the test's route does. Each test sets it. */
const handler = vi.fn<(response: Response) => Promise<{ code: string }>>();

/**
 * Stands in for a route that sets an `ETag`. It takes the path of `rotateInviteCode`, because
 * the HTTP edge serves only the contract's operations, and this one takes an `Idempotency-Key`
 * and no body.
 */
@Controller('v1/groups/:group_id/invite-code')
class TestController {
  @Post()
  @HttpCode(200)
  handle(@Res({ passthrough: true }) response: Response) {
    return handler(response);
  }
}

@Module({})
class TestModule {}

/** The whole backend, plus the test's route. Nest adds the root module's routes first. */
async function startAppWithTestRoute(databaseUrl: string): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    {
      module: TestModule,
      imports: [
        AppModule.forRoot({ databaseUrl, contract, clock: systemClock, random: systemRandom }),
      ],
      controllers: [TestController],
    },
    { logger: createLogger() },
  );
  app.use(apiVersionHeader(contract.version));
  app.use(apiKeyCheck(contract, { telegram: TEST_CHANNEL_API_KEY }));
  await app.init();
  return app;
}

describe('the ETag of a request with an Idempotency-Key', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startAppWithTestRoute(await appDatabaseUrl(postgres));
  });

  beforeEach(() => {
    handler.mockReset();
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** A request no other test makes. Sending it again is a retry. */
  function newRequest() {
    const actor = newActor();
    return { params: { group_id: uuidv7() }, headers: headersFor(actor, `tg:${actor}:1`) };
  }

  it('is the one the route set, on the first response and on a retry', async () => {
    handler.mockImplementation((response) => {
      response.setHeader('ETag', '"7"');
      return Promise.resolve({ code: 'K7QM2XWP' });
    });
    const request = newRequest();

    const first = await callOperation(app, 'rotateInviteCode', request);
    const retry = await callOperation(app, 'rotateInviteCode', request);

    expect(first.status).toBe(200);
    expect(first.headers.etag).toBe('"7"');
    expect(retry.status).toBe(200);
    expect(retry.headers.etag).toBe('"7"');
    expect(retry.text).toBe(first.text);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("is Express's own, from the body, when the route sets none", async () => {
    handler.mockResolvedValue({ code: 'K7QM2XWP' });
    const request = newRequest();

    const first = await callOperation(app, 'rotateInviteCode', request);
    const retry = await callOperation(app, 'rotateInviteCode', request);

    expect(first.headers.etag).toMatch(/^W\/"/);
    expect(retry.headers.etag).toBe(first.headers.etag);
    expect(retry.text).toBe(first.text);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('is not the one the route set when the request is then refused, nor on a retry', async () => {
    handler.mockImplementation((response) => {
      response.setHeader('ETag', '"7"');
      return Promise.reject(new NotFound());
    });
    const request = newRequest();

    const refused = await callOperation(app, 'rotateInviteCode', request);
    const retry = await callOperation(app, 'rotateInviteCode', request);

    expect(refused.status).toBe(404);
    expect(refused.headers.etag).not.toBe('"7"');
    expect(retry.status).toBe(404);
    expect(retry.headers.etag).not.toBe('"7"');
  });

  it('is not the one the route set when the commit fails', async () => {
    handler.mockImplementation(async (response) => {
      // Postgres checks at the commit that the User's Personal Group and Untracked money exist.
      await app
        .get(CurrentDatabase, { strict: false })
        .get()
        .insertInto('users')
        .values({ id: uuidv7(), personal_group_id: uuidv7(), untracked_money_id: uuidv7() })
        .execute();
      response.setHeader('ETag', '"7"');
      return { code: 'K7QM2XWP' };
    });
    const { params, headers } = newRequest();

    // Not through `callOperation`: the contract has no 500 for this operation.
    const response = await supertest(app.getHttpServer())
      .post(`/v1/groups/${params.group_id}/invite-code`)
      .set(headers);

    // The route itself succeeded, so the 500 is from the commit.
    expect(handler).toHaveResolvedTimes(1);
    expect(response.status).toBe(500);
    expect(response.headers.etag).not.toBe('"7"');
  });
});
