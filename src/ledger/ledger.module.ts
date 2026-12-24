import { Global, Module } from '@nestjs/common';
import { KyselyAccountBalances } from './adapters/kysely-account-balances.js';
import { KyselyBookRepository } from './adapters/kysely-book-repository.js';
import { KyselyCategoryRepository } from './adapters/kysely-category-repository.js';
import { ACCOUNT_BALANCES } from './application/account-balances.js';
import { BOOK_REPOSITORY } from './application/book-repository.js';
import { CATEGORY_REPOSITORY } from './application/category-repository.js';
import { LedgerFrontDesk } from './application/front-desk.js';

/**
 * The ledger module (ADR 0007): Transactions, Postings, Splits, Shares, Categories, and
 * Merchants. Global, so other modules reach its front desk without importing this module.
 */
@Global()
@Module({
  providers: [
    { provide: ACCOUNT_BALANCES, useClass: KyselyAccountBalances },
    { provide: BOOK_REPOSITORY, useClass: KyselyBookRepository },
    { provide: CATEGORY_REPOSITORY, useClass: KyselyCategoryRepository },
    LedgerFrontDesk,
  ],
  exports: [LedgerFrontDesk],
})
export class LedgerModule {}
