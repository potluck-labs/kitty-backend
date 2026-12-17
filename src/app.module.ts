import { type DynamicModule, Module } from '@nestjs/common';
import type { Contract } from './contract/contract.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { HttpEdgeModule } from './http/http-edge.module.js';
import type { ChannelApiKeys } from './shared/channel.js';
import type { Clock } from './shared/clock.js';
import type { Random } from './shared/random.js';
import { SharedModule } from './shared/shared.module.js';
import { UsersModule } from './users/users.module.js';

export interface AppModuleOptions {
  databaseUrl: string;
  channelApiKeys: ChannelApiKeys;
  contract: Contract;
  clock: Clock;
  random: Random;
}

@Module({})
export class AppModule {
  static forRoot({
    databaseUrl,
    channelApiKeys,
    contract,
    clock,
    random,
  }: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        SharedModule.forRoot({ clock, random }),
        DatabaseModule.forRoot(databaseUrl),
        HttpEdgeModule.forRoot({ contract, channelApiKeys }),
        HealthModule,
        UsersModule,
      ],
    };
  }
}
