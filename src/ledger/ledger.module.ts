import { Global, Module } from '@nestjs/common';
import { TransactionsController } from './adapters/http/transactions.controller.js';
import { KyselyAccountBalances } from './adapters/kysely-account-balances.js';
import { KyselyBookRepository } from './adapters/kysely-book-repository.js';
import { KyselyCategoryRepository } from './adapters/kysely-category-repository.js';
import { KyselyTransactionRepository } from './adapters/kysely-transaction-repository.js';
import { ACCOUNT_BALANCES } from './application/account-balances.js';
import { BOOK_REPOSITORY } from './application/book-repository.js';
import { CATEGORY_REPOSITORY } from './application/category-repository.js';
import { EditTransaction } from './application/edit-transaction.js';
import { LedgerFrontDesk } from './application/front-desk.js';
import { GetTransaction } from './application/get-transaction.js';
import { NotifyParties } from './application/notify-parties.js';
import { RecordExpense } from './application/record-expense.js';
import { RecordIncome } from './application/record-income.js';
import { RecordLoan } from './application/record-loan.js';
import { RecordSettlement } from './application/record-settlement.js';
import { RecordTransfer } from './application/record-transfer.js';
import { TRANSACTION_REPOSITORY } from './application/transaction-repository.js';

/**
 * The ledger module (ADR 0007): Transactions, Postings, Splits, Shares, Categories, and
 * Merchants. Global, so other modules reach its front desk without importing this module.
 */
@Global()
@Module({
  controllers: [TransactionsController],
  providers: [
    { provide: ACCOUNT_BALANCES, useClass: KyselyAccountBalances },
    { provide: BOOK_REPOSITORY, useClass: KyselyBookRepository },
    { provide: CATEGORY_REPOSITORY, useClass: KyselyCategoryRepository },
    { provide: TRANSACTION_REPOSITORY, useClass: KyselyTransactionRepository },
    EditTransaction,
    GetTransaction,
    LedgerFrontDesk,
    NotifyParties,
    RecordExpense,
    RecordIncome,
    RecordLoan,
    RecordSettlement,
    RecordTransfer,
  ],
  exports: [LedgerFrontDesk],
})
export class LedgerModule {}
