import { createHash, timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { CONTRACT, type Contract } from '../contract/contract.js';
import type { Channel, ChannelApiKeys } from '../shared/channel.js';
import { InvalidApiKey } from './problems.js';
import { routeOperation } from './route-operation.js';

/** The injection token for each Channel's API key. */
export const CHANNEL_API_KEYS = Symbol('ChannelApiKeys');

const CHANNEL = Symbol('Channel');

/** The Channel whose API key a request carried. Set by `ApiKeyGuard`. */
export function channelOf(request: Request): Channel {
  const channel = (request as Request & { [CHANNEL]?: Channel })[CHANNEL];
  if (channel === undefined) throw new Error('No API key guard ran for this request.');
  return channel;
}

/**
 * Lets a request in only with `Authorization: Bearer <Channel API key>`, except for operations
 * whose `security` in the contract is empty, such as `GET /health`. The key tells the backend
 * which Channel calls.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly keys: readonly { channel: Channel; digest: Buffer }[];

  constructor(
    @Inject(CONTRACT) private readonly contract: Contract,
    @Inject(CHANNEL_API_KEYS) keys: ChannelApiKeys,
  ) {
    this.keys = Object.entries(keys).map(([channel, key]) => ({
      channel: channel as Channel,
      digest: sha256(key),
    }));
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    // A route the contract doesn't know still needs a key.
    if (routeOperation(this.contract, request)?.needsApiKey === false) return true;

    const channel = this.channelWithKey(bearerToken(request.headers.authorization));
    if (channel === undefined) throw new InvalidApiKey();
    (request as Request & { [CHANNEL]?: Channel })[CHANNEL] = channel;
    return true;
  }

  /**
   * Compares the digests in constant time, and compares every key, so the time taken says
   * nothing about the key or about which Channel's key came close.
   */
  private channelWithKey(token: string | undefined): Channel | undefined {
    if (token === undefined) return undefined;
    const digest = sha256(token);
    let match: Channel | undefined;
    for (const key of this.keys) {
      if (timingSafeEqual(digest, key.digest)) match = key.channel;
    }
    return match;
  }
}

/** The token of a `Bearer` Authorization header. The scheme is case-insensitive (RFC 9110). */
function bearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer +(\S+)$/i.exec(header ?? '');
  return match?.[1];
}

function sha256(text: string): Buffer {
  return createHash('sha256').update(text, 'utf8').digest();
}
