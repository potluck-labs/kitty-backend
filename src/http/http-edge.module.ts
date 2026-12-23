import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { CONTRACT, type Contract } from '../contract/contract.js';
import { ActorGuard, ActorUsernameGuard } from './actor.js';
import { IdempotencyCleanup } from './idempotency-cleanup.js';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { IdempotentRequests } from './idempotent-requests.js';
import { ProblemFilter } from './problem.filter.js';
import { RequestCheckGuard } from './request-check.guard.js';

/**
 * The request mechanics every route shares (ADR 0007). The API key is checked before any of
 * them, in `apiKeyCheck`, which `createApp` puts in front of Nest.
 */
@Module({})
export class HttpEdgeModule {
  static forRoot(contract: Contract): DynamicModule {
    return {
      module: HttpEdgeModule,
      providers: [
        { provide: CONTRACT, useValue: contract },
        // Global guards run in this order. The username guard checks the headers itself, so a
        // request whose body breaks the contract still keeps the username before it gets 400.
        { provide: APP_GUARD, useClass: ActorUsernameGuard },
        { provide: APP_GUARD, useClass: RequestCheckGuard },
        { provide: APP_GUARD, useClass: ActorGuard },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_FILTER, useClass: ProblemFilter },
        IdempotentRequests,
        IdempotencyCleanup,
      ],
    };
  }
}
