import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UNBUILT_OPERATIONS } from '../../src/contract/unbuilt-operations.js';
import { startApp } from '../support/app.js';
import { contract } from '../support/contract.js';

interface ExpressLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

// These tests make no database query, so they need no Postgres.
describe('the routes', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startApp({ databaseUrl: 'postgres://nobody@127.0.0.1:1/none' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('are exactly the contract operations that are not on the unbuilt list', () => {
    // Express 5's `app.router`. Its types leave out `route.methods`, which the runtime has.
    const express = app.getHttpAdapter().getInstance() as unknown;
    const { router } = express as { router: { stack: ExpressLayer[] } };
    const routes = router.stack.flatMap(({ route }) =>
      route === undefined
        ? []
        : Object.keys(route.methods).map(
            (method) => `${method.toUpperCase()} ${route.path.replace(/:(\w+)/g, '{$1}')}`,
          ),
    );

    const built = contract.operations
      .filter(({ operationId }) => !UNBUILT_OPERATIONS.includes(operationId))
      .map(({ method, path }) => `${method.toUpperCase()} ${path}`);

    expect(routes.sort()).toEqual(built.sort());
  });

  // The contract has no response for a route that doesn't exist, so this request goes around
  // callOperation.
  it('answer an operation on the unbuilt list with 404, still carrying Kitty-API-Version', async () => {
    const response = await request(app.getHttpServer()).post('/v1/users').send({});

    expect(response.status).toBe(404);
    expect(response.headers['kitty-api-version']).toBe(contract.version);
  });
});
