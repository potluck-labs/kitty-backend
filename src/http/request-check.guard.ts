import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { CONTRACT, type Contract, type RequestParameters } from '../contract/contract.js';
import { InvalidRequest } from './problems.js';
import { operationOf } from './matched-route.js';

/** Refuses any request whose body, parameters, or headers don't match `channel-api.yaml`. */
@Injectable()
export class RequestCheckGuard implements CanActivate {
  constructor(@Inject(CONTRACT) private readonly contract: Contract) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    // Guards run after routing, so a route has matched.
    const operation = operationOf(this.contract, request);
    // The routes test keeps every route in the contract, so this is a bug in the backend.
    if (operation === undefined) throw new Error('The route is not an operation in the contract.');
    if (!operation.checksRequests) return true;

    const problems = this.contract.checkRequest(operation.operationId, {
      ...parametersOf(request),
      hasBody: hasBody(request),
      mediaType: request.headers['content-type']?.split(';')[0]?.trim().toLowerCase(),
      body: request.body as unknown,
    });
    if (problems.length > 0) throw new InvalidRequest(problems.join(' '));
    return true;
  }
}

/** The parts of the request that the contract lists as parameters. */
export function parametersOf(request: Request): RequestParameters {
  return {
    params: request.params as Record<string, string>,
    query: request.query,
    headers: request.headers,
  };
}

/** A request has a body when it says so, even if the body parser left it alone (RFC 9112). */
function hasBody(request: Request): boolean {
  return (
    request.headers['transfer-encoding'] !== undefined ||
    Number(request.headers['content-length'] ?? '0') > 0
  );
}
