import { type DynamicModule, Module } from '@nestjs/common';
import { CLOCK, type Clock } from './clock.js';
import { HourlyJobs } from './hourly-jobs.js';
import { RANDOM, type Random } from './random.js';

@Module({})
export class SharedModule {
  static forRoot({ clock, random }: { clock: Clock; random: Random }): DynamicModule {
    return {
      module: SharedModule,
      global: true,
      providers: [
        { provide: CLOCK, useValue: clock },
        { provide: RANDOM, useValue: random },
        HourlyJobs,
      ],
      exports: [CLOCK, RANDOM, HourlyJobs],
    };
  }
}
