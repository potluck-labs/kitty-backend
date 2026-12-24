import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { Contract } from '../../src/contract/contract.js';
import { type Clock, systemClock } from '../../src/shared/clock.js';
import { systemRandom } from '../../src/shared/random.js';
import { PRIVACY_NOTICES } from '../../src/users/application/privacy-notices.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';
import { appDatabaseUrl, migrate, startPostgres } from './postgres.js';

export interface Backend {
  /** The provider the backend uses for this class or token. */
  get<T>(token: symbol | (abstract new (...args: never[]) => T)): T;
  /** Closes the backend, then stops its Postgres. */
  stop(): Promise<void>;
}

/**
 * The backend's modules without HTTP, for adapter tests. They run on their own migrated Postgres,
 * logged in as `kitty_app`. `notices` replaces the privacy notices that ship.
 */
export async function startBackend({
  clock = systemClock,
  notices,
}: { clock?: Clock; notices?: readonly PrivacyNotice[] } = {}): Promise<Backend> {
  const postgres = await startPostgres();
  await migrate(postgres);
  const builder = Test.createTestingModule({
    imports: [
      AppModule.forRoot({
        databaseUrl: await appDatabaseUrl(postgres),
        contract: new Contract(),
        clock,
        random: systemRandom,
      }),
    ],
  });
  if (notices !== undefined) builder.overrideProvider(PRIVACY_NOTICES).useValue(notices);
  const modules = await builder.compile();
  await modules.init();
  return {
    get: (token) => modules.get(token, { strict: false }),
    stop: async () => {
      await modules.close();
      await postgres.stop();
    },
  };
}
