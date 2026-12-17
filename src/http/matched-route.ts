import type { Request } from 'express';

/**
 * The pattern of the route that matched a request, such as `/v1/chats/:chat_id`, or undefined
 * when no route matched or routing hasn't happened yet.
 */
export function matchedRoute(request: Request): string | undefined {
  const route = request.route as { path?: unknown } | undefined;
  return typeof route?.path === 'string' ? `${request.baseUrl}${route.path}` : undefined;
}
