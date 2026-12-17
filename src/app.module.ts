import { type DynamicModule, Module } from '@nestjs/common';
import type { Contract } from './contract/contract.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { HttpEdgeModule } from './http/http-edge.module.js';
import type { Clock } from './shared/clock.js';
import type { Random } from './shared/random.js';
import { SharedModule } from './shared/shared.module.js';
import { UsersModule } from './users/users.module.js';

export interface AppModuleOptions {
  databaseUrl: string;
  contract: Contract;
  clock: Clock;
  random: Random;
}

@Module({})
export class AppModule {
  static forRoot({ databaseUrl, contract, clock, random }: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        SharedModule.forRoot({ clock, random }),
        DatabaseModule.forRoot(databaseUrl),
        HttpEdgeModule.forRoot(contract),
        HealthModule,
        UsersModule,
      ],
    };
  }
}
