import type { Request } from 'express';
import type { Contract, Operation } from '../contract/contract.js';

/**
 * The pattern of the route that matched a request, such as `/v1/chats/:chat_id`, or undefined
 * when no route matched or routing hasn't happened yet.
 */
export function matchedRoute(request: Request): string | undefined {
  const route = request.route as { path?: unknown } | undefined;
  return typeof route?.path === 'string' ? `${request.baseUrl}${route.path}` : undefined;
}

/** The contract's operation for the route that matched a request, if any route did. */
export function operationOf(contract: Contract, request: Request): Operation | undefined {
  const route = matchedRoute(request);
  return route === undefined ? undefined : contract.operationAt(request.method, route);
}
