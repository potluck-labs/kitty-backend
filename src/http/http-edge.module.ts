import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { CONTRACT, type Contract } from '../contract/contract.js';
import type { ChannelApiKeys } from '../shared/channel.js';
import { ApiKeyGuard, CHANNEL_API_KEYS } from './api-key.guard.js';
import { ProblemFilter } from './problem.filter.js';
import { RequestCheckGuard } from './request-check.guard.js';

/**
 * The request mechanics every route shares (ADR 0007). Guards run in the order listed: the
 * API key first, so a caller without the key learns nothing else about its request.
 */
@Module({})
export class HttpEdgeModule {
  static forRoot({
    contract,
    channelApiKeys,
  }: {
    contract: Contract;
    channelApiKeys: ChannelApiKeys;
  }): DynamicModule {
    return {
      module: HttpEdgeModule,
      providers: [
        { provide: CONTRACT, useValue: contract },
        { provide: CHANNEL_API_KEYS, useValue: channelApiKeys },
        { provide: APP_GUARD, useClass: ApiKeyGuard },
        { provide: APP_GUARD, useClass: RequestCheckGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
