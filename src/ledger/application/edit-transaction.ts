import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { checkGroupStays, checkKindStays, nextRevision } from '../domain/edit.js';
import {
  checkExpense,
  type ExpenseFields,
  expensePostings,
  sharesAfterEdit,
} from '../domain/expense.js';
import { checkIncome, type IncomeFields, incomePostings } from '../domain/income.js';
import {
  checkLoanOrSettlement,
  type LoanOrSettlementFields,
  loanOrSettlementPostings,
} from '../domain/loan-and-settlement.js';
import type { PlannedPosting } from '../domain/planned-posting.js';
import { moneyIn, moneyOut, type RecordedTransaction } from '../domain/recorded-transaction.js';
import type { Sender } from '../domain/sender.js';
import type { Revision, TransactionFields } from '../domain/transaction.js';
import { checkTransfer, type TransferFields, transferPostings } from '../domain/transfer.js';
import { accountOnSide, accountsOnSides } from './account-on-side.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { GetTransaction } from './get-transaction.js';
import { type ChangeRequest, lockForChange } from './lock-for-change.js';
import { placePostings } from './place-postings.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import type { TransactionView } from './transaction-view.js';

/** The whole Transaction as it is from now on, in the fields of its kind. */
export type TransactionEdit =
  | ({ readonly kind: 'income' } & IncomeFields)
  | ({ readonly kind: 'transfer' } & TransferFields)
  | ({ readonly kind: 'expense' } & ExpenseFields)
  | LoanOrSettlementFields;

export interface EditTransactionRequest extends ChangeRequest {
  readonly edit: TransactionEdit;
}

/** The User who sends an edit, and when. */
interface EditSender extends Sender {
  readonly userId: Id;
  readonly now: Date;
}

/** Replaces a whole Transaction as a new revision (ADR 0004), all or nothing. */
@Injectable()
export class EditTransaction {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    private readonly getTransaction: GetTransaction,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ edit, ...change }: EditTransactionRequest): Promise<TransactionView> {
    const { userId, transactionId } = change;
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const transaction = await lockForChange(this.transactions, this.groups, change);
      checkKindStays(transaction, edit.kind);
      const revision = await this.revise(transaction, edit, {
        ...sender,
        userId,
        now: this.clock.now(),
      });
      await this.transactions.addRevision(transactionId, revision);
      return this.getTransaction.execute({ userId, transactionId });
    });
  }

  /** Checks the fields of its kind, and gives the revision that the edit adds. */
  private revise(
    transaction: RecordedTransaction,
    edit: TransactionEdit,
    sender: EditSender,
  ): Promise<Revision> {
    const owner = { kind: 'user', id: sender.userId } as const;
    switch (edit.kind) {
      case 'income': {
        const { accountId } = moneyIn(transaction);
        const account = checkIncome(edit, sender, sender.now, accountId);
        const planned = incomePostings(edit, account, owner);
        return this.withNoGroup(transaction, edit, planned, sender);
      }
      case 'transfer': {
        const planned = transferPostings(edit, checkTransfer(edit, sender, sender.now), owner);
        return this.withNoGroup(transaction, edit, planned, sender);
      }
      case 'expense':
        return this.expense(transaction, edit, sender);
      case 'loan':
      case 'settlement':
        return this.loanOrSettlement(transaction, edit, sender);
    }
  }

  /** The next revision of an Expense. */
  private async expense(
    transaction: RecordedTransaction,
    fields: ExpenseFields,
    sender: EditSender,
  ): Promise<Revision> {
    checkGroupStays(transaction, fields.groupId);
    const { userId, timeZone, now } = sender;
    const seen = {
      userId,
      groups: await this.groups.currentGroupsOf(userId),
      category: await this.categories.findById(fields.categoryId),
    };
    const checked = checkExpense(fields, sender, seen, now, moneyOut(transaction));
    const shares = sharesAfterEdit(transaction, fields, checked, this.random);
    const paidFrom = await accountOnSide(this.users, checked.payer, checked.paidFrom);
    const planned = expensePostings(fields, checked, shares, paidFrom);
    const postings = await placePostings(this.books, planned, this.newId);
    return nextRevision(
      transaction,
      {
        authorMemberId: checked.ownMember.id,
        categoryId: checked.category.id,
        merchant: fields.merchant,
        split: fields.split,
      },
      fields,
      { postings, timeZone, now },
      this.newId,
    );
  }

  /** The next revision of a Loan or a Settlement. */
  private async loanOrSettlement(
    transaction: RecordedTransaction,
    fields: LoanOrSettlementFields,
    sender: EditSender,
  ): Promise<Revision> {
    checkGroupStays(transaction, fields.groupId);
    const { userId, timeZone, now } = sender;
    const seen = { userId, groups: await this.groups.currentGroupsOf(userId) };
    const before = { from: moneyOut(transaction), to: moneyIn(transaction) };
    const checked = checkLoanOrSettlement(fields, sender, seen, now, before);
    const sides = await accountsOnSides(this.users, checked);
    const planned = loanOrSettlementPostings(fields, sides);
    const postings = await placePostings(this.books, planned, this.newId);
    return nextRevision(
      transaction,
      { authorMemberId: checked.ownMember.id, categoryId: null, merchant: null, split: null },
      fields,
      { postings, timeZone, now },
      this.newId,
    );
  }

  /** The next revision of a Transfer or an Income. */
  private async withNoGroup(
    transaction: RecordedTransaction,
    fields: TransactionFields,
    planned: readonly PlannedPosting[],
    { timeZone, now }: EditSender,
  ): Promise<Revision> {
    const postings = await placePostings(this.books, planned, this.newId);
    return nextRevision(
      transaction,
      { authorMemberId: null, categoryId: null, merchant: null, split: null },
      fields,
      { postings, timeZone, now },
      this.newId,
    );
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
