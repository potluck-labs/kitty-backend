import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { ActorGuard, NeedsUser, NoticeExempt } from '../../src/http/actor.js';
import { HealthController } from '../../src/health/health.controller.js';
import { apiKeyCheck } from '../../src/http/api-key.js';
import { problemResponse } from '../../src/http/problem.filter.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { PrivacyNoticeController } from '../../src/users/adapters/http/privacy-notice.controller.js';
import { UsersController } from '../../src/users/adapters/http/users.controller.js';
import { NoticeAcceptancesController } from '../../src/users/adapters/http/notice-acceptances.controller.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { KeepUsername } from '../../src/users/application/keep-username.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';
import { TEST_CHANNEL_API_KEY } from '../support/channel-api-key.js';
import { contract } from '../support/contract.js';
import {
  countingRandom,
  fixedClock,
  InMemoryBooks,
  InMemoryCategories,
  InMemoryGroups,
  InMemoryUsers,
  passThroughUnitOfWork,
} from '../support/fakes.js';

const ANA = '1001';

/** Ana signs up under notice version 1. Calling `shipVersion2` puts version 2 in force. */
async function setUp() {
  const users = new InMemoryUsers();
  const notices: PrivacyNotice[] = [{ version: 1, markdown: 'Version 1' }];
  const clock = fixedClock(new Date('2026-12-21T09:00:00.000Z'));
  const random = countingRandom();
  await new SignUp(
    users,
    new GroupsFrontDesk(new InMemoryGroups(), clock, random),
    new LedgerFrontDesk(new InMemoryCategories(), new InMemoryBooks(), clock, random),
    passThroughUnitOfWork,
    notices,
    clock,
    random,
  ).execute({
    channel: 'telegram',
    channelUserId: ANA,
    username: 'ana',
    noticeVersion: 1,
    firstName: 'Ana',
  });
  const frontDesk = new UsersFrontDesk(
    users,
    new KeepUsername(users, passThroughUnitOfWork),
    notices,
  );
  return {
    guard: new ActorGuard(new Reflector(), frontDesk),
    shipVersion2: () => notices.push({ version: 2, markdown: 'Version 2' }),
  };
}

/** A route that acts for a User and may get `notice_not_accepted`, as most routes will. */
class TrackingController {
  @NeedsUser()
  track(): void {}
}

/**
 * Stand-ins for exempt operations not built yet. Each one's own ticket adds an HTTP test, and
 * declares its route the same way.
 */
class ExemptStandInsController {
  /** `GET /v1/me/export` and `POST /v1/me/erasure` act for a User, but are exempt. */
  @NeedsUser()
  @NoticeExempt()
  exportOrErase(): void {}

  /** A Channel call, such as `GET /v1/notifications`, has no `Kitty-Actor`, so needs no User. */
  channelCall(): void {}
}

/** The guard's view of a request from `actor` to a route, after the API key check let it in. */
function requestTo(
  controller: abstract new (...args: never[]) => unknown,
  handler: string,
  actor: string | undefined,
): ExecutionContext {
  const request = {
    method: 'POST',
    path: '/v1/me/notice-acceptances',
    headers: {
      authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
      ...(actor === undefined ? {} : { 'kitty-actor': actor }),
    },
  } as unknown as Request;
  apiKeyCheck(contract, { telegram: TEST_CHANNEL_API_KEY })(request, {} as never, (error) => {
    if (error !== undefined) throw error;
  });
  return {
    getHandler: () => (controller.prototype as Record<string, unknown>)[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** The Problem Details body the HTTP edge sends for what the guard throws. */
async function problemFrom(check: Promise<boolean>): Promise<unknown> {
  const error = await check.then(
    () => expect.fail('The guard let the request in.'),
    (thrown: unknown) => thrown,
  );
  return JSON.parse(problemResponse(error).body);
}

describe('the notice check', () => {
  it('lets in a User who accepted the current notice', async () => {
    const { guard } = await setUp();

    await expect(guard.canActivate(requestTo(TrackingController, 'track', ANA))).resolves.toBe(
      true,
    );
  });

  it('refuses a User on an older version with 403 notice_not_accepted and current_version', async () => {
    const { guard, shipVersion2 } = await setUp();
    shipVersion2();

    const body = await problemFrom(guard.canActivate(requestTo(TrackingController, 'track', ANA)));

    expect(body).toMatchObject({ status: 403, code: 'notice_not_accepted', current_version: 2 });
    expect(contract.checkProblem(body)).toEqual([]);
  });

  // These routes need a User, so only their NoticeExempt mark lets Ana in.
  it.each([
    ['acceptNotice', NoticeAcceptancesController, 'accept'],
    ['the export and Erasure', ExemptStandInsController, 'exportOrErase'],
  ] as const)(
    'lets %s in for a User on an older version, by its NoticeExempt mark',
    async (_name, controller, handler) => {
      const { guard, shipVersion2 } = await setUp();
      shipVersion2();

      await expect(guard.canActivate(requestTo(controller, handler, ANA))).resolves.toBe(true);
    },
  );

  // These routes need no User, so they never get the notice check and carry no mark.
  it.each([
    ['getPrivacyNotice', PrivacyNoticeController, 'get', ANA],
    ['createUser', UsersController, 'create', ANA],
    ['getHealth', HealthController, 'getHealth', undefined],
    ['a Channel call', ExemptStandInsController, 'channelCall', undefined],
  ] as const)(
    'lets %s in for a User on an older version, since it needs no User',
    async (_name, controller, handler, actor) => {
      const { guard, shipVersion2 } = await setUp();
      shipVersion2();

      await expect(guard.canActivate(requestTo(controller, handler, actor))).resolves.toBe(true);
    },
  );

  it('refuses an unknown actor with actor_not_registered before the notice', async () => {
    const { guard, shipVersion2 } = await setUp();
    shipVersion2();

    const body = await problemFrom(
      guard.canActivate(requestTo(TrackingController, 'track', '9999')),
    );

    expect(body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });
});
