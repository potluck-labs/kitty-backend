import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { ClsPluginTransactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterKysely } from '@nestjs-cls/transactional-adapter-kysely';
import type { Kysely } from 'kysely';
import { ClsModule } from 'nestjs-cls';
import { UNIT_OF_WORK, type UnitOfWork } from '../shared/unit-of-work.js';
import { DATABASE, type Database } from './database.js';

// The only file that imports `nestjs-cls` and `@nestjs-cls/transactional` (ADR 0013). Use cases
// see `UnitOfWork`, and adapters see `CurrentDatabase`.

type Host = TransactionHost<TransactionalAdapterKysely<Database>>;

/** The unit of work from ADR 0007, as one Postgres transaction. */
@Injectable()
export class KyselyUnitOfWork implements UnitOfWork {
  constructor(@Inject(TransactionHost) private readonly host: Host) {}

  allOrNothing<T>(work: () => Promise<T>): Promise<T> {
    // Joins a transaction that is already running, so a use case may call another.
    return this.host.withTransaction(work);
  }
}

/** The Kysely that database adapters query with, so they join the unit of work on their own. */
@Injectable()
export class CurrentDatabase {
  constructor(@Inject(TransactionHost) private readonly host: Host) {}

  /** The transaction of the running `allOrNothing`, or the pool outside one. */
  get(): Kysely<Database> {
    return this.host.tx;
  }
}

/** Provides `UNIT_OF_WORK` and `CurrentDatabase` everywhere. Needs the `DatabaseModule`. */
@Global()
@Module({
  imports: [
    ClsModule.forRoot({
      plugins: [
        new ClsPluginTransactional({
          adapter: new TransactionalAdapterKysely({ kyselyInstanceToken: DATABASE }),
        }),
      ],
    }),
  ],
  providers: [{ provide: UNIT_OF_WORK, useClass: KyselyUnitOfWork }, CurrentDatabase],
  exports: [UNIT_OF_WORK, CurrentDatabase],
})
export class TransactionsModule {}
