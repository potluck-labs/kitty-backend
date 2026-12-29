import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { NotifyParties } from '../../src/ledger/application/notify-parties.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import { CLOCK, type Clock } from '../../src/shared/clock.js';
import { RANDOM, type Random } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import type { Backend } from './backend.js';

/** The backend's `EditTransaction` with these parts in place of its own, for adapter tests. */
export function editTransactionWith(
  backend: Backend,
  {
    books = backend.get<BookRepository>(BOOK_REPOSITORY),
    transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY),
    unitOfWork = backend.get<UnitOfWork>(UNIT_OF_WORK),
  }: { books?: BookRepository; transactions?: TransactionRepository; unitOfWork?: UnitOfWork },
): EditTransaction {
  return new EditTransaction(
    backend.get(UsersFrontDesk),
    backend.get(GroupsFrontDesk),
    backend.get<CategoryRepository>(CATEGORY_REPOSITORY),
    books,
    transactions,
    backend.get(GetTransaction),
    backend.get(NotifyParties),
    unitOfWork,
    backend.get<Clock>(CLOCK),
    backend.get<Random>(RANDOM),
  );
}
