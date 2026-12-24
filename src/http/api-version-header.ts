import type { RequestHandler } from 'express';

export const API_VERSION_HEADER = 'Kitty-API-Version';

/** Sets `Kitty-API-Version` before routing, so every response carries it, errors included. */
export function apiVersionHeader(version: string): RequestHandler {
  return (_request, response, next) => {
    response.setHeader(API_VERSION_HEADER, version);
    next();
  };
}
