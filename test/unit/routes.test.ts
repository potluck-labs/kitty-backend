import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { UNBUILT_OPERATIONS } from '../../src/contract/unbuilt-operations.js';
import { contract } from '../support/contract.js';

interface ExpressLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

describe('the routes', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    // The pool connects on the first query, and this test makes none.
    app = await createApp({ databaseUrl: 'postgres://nobody@127.0.0.1:1/none' });
    await app.init();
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
});
