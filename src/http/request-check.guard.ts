import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { CONTRACT, type Contract } from '../contract/contract.js';
import { InvalidRequest } from './problems.js';
import { matchedRoute } from './matched-route.js';

/** Refuses any request whose body, parameters, or headers don't match `channel-api.yaml`. */
@Injectable()
export class RequestCheckGuard implements CanActivate {
  constructor(@Inject(CONTRACT) private readonly contract: Contract) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    // Guards run after routing, so a route has matched.
    const route = matchedRoute(request);
    const operation =
      route === undefined ? undefined : this.contract.operationAt(request.method, route);
    // The routes test keeps every route in the contract, so this is a bug in the backend.
    if (operation === undefined) throw new Error('The route is not an operation in the contract.');
    if (!operation.checksRequests) return true;

    const problems = this.contract.checkRequest(operation.operationId, {
      params: request.params as Record<string, string>,
      query: request.query,
      headers: request.headers,
      hasBody: hasBody(request),
      mediaType: request.headers['content-type']?.split(';')[0]?.trim().toLowerCase(),
      body: request.body as unknown,
    });
    if (problems.length > 0) throw new InvalidRequest(problems.join(' '));
    return true;
  }
}

/** A request has a body when it says so, even if the body parser left it alone (RFC 9112). */
function hasBody(request: Request): boolean {
  return (
    request.headers['transfer-encoding'] !== undefined ||
    Number(request.headers['content-length'] ?? '0') > 0
  );
}
