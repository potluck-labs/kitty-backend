import type { Request } from 'express';
import type { Contract, Operation } from '../contract/contract.js';

/**
 * The contract operation of the route that matched a request. Guards run after routing, so
 * Express has set `request.route`.
 */
export function routeOperation(contract: Contract, request: Request): Operation | undefined {
  const route = request.route as { path?: unknown } | undefined;
  if (typeof route?.path !== 'string') return undefined;
  return contract.operationAt(request.method, `${request.baseUrl}${route.path}`);
}
