import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { Contract } from '../contract/contract.js';
import type { Channel, ChannelApiKeys } from '../shared/channel.js';
import { InvalidApiKey } from './problems.js';

const CHANNEL = Symbol('Channel');

/** The Channel whose API key a request carried. Set by `apiKeyCheck`. */
export function channelOf(request: Request): Channel {
  const channel = (request as Request & { [CHANNEL]?: Channel })[CHANNEL];
  if (channel === undefined) throw new Error('No API key check ran for this request.');
  return channel;
}

/**
 * Lets a request in only with `Authorization: Bearer <Channel API key>`, except for operations
 * whose `security` in the contract is empty, such as `GET /health`. The key tells the backend
 * which Channel calls.
 *
 * ADR 0007 calls this check a guard. It is Express middleware instead, because Nest runs guards
 * only after it has parsed the body and found a route. As a guard, a path with no route would
 * get `404` and a body that isn't JSON `400`, both without a key, so a caller without the key
 * could learn which routes exist.
 */
export function apiKeyCheck(contract: Contract, keys: ChannelApiKeys): RequestHandler {
  const digests = Object.entries(keys).map(([channel, key]) => ({
    channel: channel as Channel,
    digest: sha256(key),
  }));

  /**
   * Compares the digests in constant time, and compares every key, so the time taken says
   * nothing about the key or about which Channel's key came close.
   */
  function channelWithKey(token: string | undefined): Channel | undefined {
    if (token === undefined) return undefined;
    const digest = sha256(token);
    let match: Channel | undefined;
    for (const key of digests) {
      if (timingSafeEqual(digest, key.digest)) match = key.channel;
    }
    return match;
  }

  return (request, _response, next) => {
    if (contract.operationForUrl(request.method, request.path)?.needsApiKey === false) {
      next();
      return;
    }
    const channel = channelWithKey(bearerToken(request.headers.authorization));
    if (channel === undefined) {
      next(new InvalidApiKey());
      return;
    }
    (request as Request & { [CHANNEL]?: Channel })[CHANNEL] = channel;
    next();
  };
}

/** The token of a `Bearer` Authorization header. The scheme is case-insensitive (RFC 9110). */
function bearerToken(header: string | undefined): string | undefined {
  return /^Bearer +(\S+)$/i.exec(header ?? '')?.[1];
}

function sha256(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}
