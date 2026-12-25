import type { LoggerService } from '@nestjs/common';
import type { RequestHandler } from 'express';
import { matchedRoute } from './matched-route.js';

/**
 * Logs one line per request when its response is sent. It logs the route, such as
 * `/v1/chats/:chat_id`, and never the URL, headers, or body, because those can carry what the Log
 * rule and `createLogger` keep out of the logs: a User's name, Channel id, or Username, an amount,
 * free text a User typed, an Account or Category name, or a time zone. The headers carry the API
 * key too.
 */
export function requestLog(logger: LoggerService): RequestHandler {
  return (request, response, next) => {
    const started = performance.now();
    response.on('finish', () => {
      logger.log('request', {
        method: request.method,
        route: matchedRoute(request) ?? null,
        status: response.statusCode,
        duration_ms: Math.round(performance.now() - started),
      });
    });
    next();
  };
}
