import type { LoggerService } from '@nestjs/common';
import type { Request, RequestHandler } from 'express';

/**
 * Logs one line per request when its response is sent. It logs the route, such as
 * `/v1/chats/:chat_id`, and never the URL, headers, or body, because those can carry a
 * Telegram id, a username, a name, an amount, or the API key.
 */
export function requestLog(logger: LoggerService): RequestHandler {
  return (request, response, next) => {
    const started = performance.now();
    response.on('finish', () => {
      logger.log('request', {
        method: request.method,
        route: routeOf(request),
        status: response.statusCode,
        duration_ms: Math.round(performance.now() - started),
      });
    });
    next();
  };
}

/** The matched route's pattern, or null when no route matched. */
function routeOf(request: Request): string | null {
  const route = request.route as { path?: unknown } | undefined;
  return typeof route?.path === 'string' ? `${request.baseUrl}${route.path}` : null;
}
