import { createHash } from 'node:crypto';
import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { CONTRACT, type Contract } from '../contract/contract.js';
import { channelOf } from './api-key.js';
import { type HttpResponse, SendResponse } from './http-response.js';
import { IdempotentRequests } from './idempotent-requests.js';
import { matchedRoute } from './matched-route.js';

/**
 * Replays `Idempotency-Key` (ADR 0007): runs each request of an operation that takes the key
 * once, and answers a retry with the stored response, so a bot retry or a double tap never
 * writes twice. Interceptors run after the guards and before the route, so the request matches
 * the contract and the check comes before any domain rule.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(CONTRACT) private readonly contract: Contract,
    private readonly requests: IdempotentRequests,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const route = matchedRoute(request);
    const operation =
      route === undefined ? undefined : this.contract.operationAt(request.method, route);
    if (operation?.takesIdempotencyKey !== true) return next.handle();

    const key = request.headers['idempotency-key'];
    // The request check refuses a request without it, so this is a bug in the backend.
    if (typeof key !== 'string') throw new Error('The request has no Idempotency-Key.');
    const status =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, context.getHandler()) ??
      (request.method === 'POST' ? 201 : 200);

    return from(
      this.requests
        .run({ channel: channelOf(request), key, fingerprint: fingerprintOf(request) }, async () =>
          successResponse(status, await lastValueFrom(next.handle(), { defaultValue: undefined })),
        )
        // The `ProblemFilter` sends it as stored, so the first response and a replay are the same.
        .then((response) => {
          throw new SendResponse(response);
        }),
    );
  }
}

/** What makes a retry the same request: the method, the path, `Kitty-Actor`, and the body. */
function fingerprintOf(request: Request): Buffer {
  const actor = request.headers['kitty-actor'] ?? null;
  const body = (request.body as unknown) ?? null;
  return createHash('sha256')
    .update(JSON.stringify([request.method, request.path, actor, body]), 'utf8')
    .digest();
}

/** The response a route's value makes, as Express's `res.json` would send it. */
function successResponse(status: number, value: unknown): HttpResponse {
  if (value === undefined) return { status, headers: {}, body: '' };
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(value),
  };
}
