import { type DynamicModule, Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import type { Clock } from './shared/clock.js';
import type { Random } from './shared/random.js';
import { SharedModule } from './shared/shared.module.js';

export interface AppModuleOptions {
  databaseUrl: string;
  clock: Clock;
  random: Random;
}

@Module({})
export class AppModule {
  static forRoot({ databaseUrl, clock, random }: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        SharedModule.forRoot({ clock, random }),
        DatabaseModule.forRoot(databaseUrl),
        HealthModule,
      ],
    };
  }
}
