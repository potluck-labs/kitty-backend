import { Module } from '@nestjs/common';
import { BalancesController } from './adapters/http/balances.controller.js';
import { KyselyDebts } from './adapters/kysely-debts.js';
import { DEBTS } from './application/debts.js';
import { GetGroupBalances } from './application/get-group-balances.js';
import { GetMyBalances } from './application/get-my-balances.js';

/**
 * The statistics module (ADR 0007): read queries only, over the ledger's Postings. It has no front
 * desk, because no other module asks it anything.
 */
@Module({
  controllers: [BalancesController],
  providers: [{ provide: DEBTS, useClass: KyselyDebts }, GetGroupBalances, GetMyBalances],
})
export class StatisticsModule {}
