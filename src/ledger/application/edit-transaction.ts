import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { checkGroupStays, checkKindStays, nextRevision } from '../domain/edit.js';
import {
  checkExpense,
  type ExpenseFields,
  expenseParties,
  expensePostings,
  sharesAfterEdit,
} from '../domain/expense.js';
import { checkIncome, type IncomeFields, incomePostings } from '../domain/income.js';
import {
  checkLoanOrSettlement,
  type LoanOrSettlementFields,
  loanOrSettlementParties,
  loanOrSettlementPostings,
} from '../domain/loan-and-settlement.js';
import { concernedByEdit, type UserParty } from '../domain/party.js';
import type { PlannedPosting } from '../domain/planned-posting.js';
import { moneyIn, moneyOut, type RecordedTransaction } from '../domain/recorded-transaction.js';
import type { Sender } from '../domain/sender.js';
import type { Revision, Seen } from '../domain/transaction.js';
import { checkTransfer, type TransferFields, transferPostings } from '../domain/transfer.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { findChosenAccount, withChosenAccounts } from './find-chosen-account.js';
import { GetTransaction } from './get-transaction.js';
import { type ChangeRequest, lockForChange } from './lock-for-change.js';
import { NotifyParties } from './notify-parties.js';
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
  /** The Channel the User used. It delivers the Notifications to the others. */
  readonly channel: Channel;
}

/** The User who sends an edit, their Groups, and when. */
interface EditSender extends Sender, Seen {
  readonly now: Date;
}

/** What an edit makes of a Transaction, once every rule of its kind has passed. */
interface CheckedEdit {
  readonly planned: readonly PlannedPosting[];
  /** The Parties from now on. Nobody when it has no Group, because then it is only the sender's. */
  readonly parties: readonly UserParty[];
  readonly onlyOnExpense: Pick<Revision, 'categoryId' | 'merchant' | 'split'>;
}

/** `onlyOnExpense` of any other kind. */
const NOT_AN_EXPENSE = { categoryId: null, merchant: null, split: null };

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
    private readonly notifyParties: NotifyParties,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ edit, channel, ...change }: EditTransactionRequest): Promise<TransactionView> {
    const { userId, transactionId } = change;
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const locked = await lockForChange(this.transactions, this.groups, change);
      const { transaction, inGroup, groups } = locked;
      checkKindStays(transaction, edit.kind);
      const now = this.clock.now();
      const checked = await this.check(transaction, edit, { ...sender, userId, groups, now });
      const revision = nextRevision(
        transaction,
        { authorMemberId: inGroup?.ownMember.id ?? null, ...checked.onlyOnExpense },
        edit,
        {
          postings: await placePostings(this.books, checked.planned, this.newId),
          timeZone: sender.timeZone,
          now,
        },
        this.newId,
      );
      const concerned =
        inGroup === null ? [] : concernedByEdit(transaction, inGroup.group, checked.parties);
      const told = await this.notifyParties.withPrevious(concerned, transactionId);
      await this.transactions.addRevision(transactionId, revision);
      if (inGroup !== null) {
        const editedBy = inGroup.ownMember;
        const edited = { transactionId, userId, channel, editedBy, concerned: told };
        await this.notifyParties.ofEdited(edited);
      }
      return this.getTransaction.execute({ userId, transactionId });
    });
  }

  /** Checks the fields by the rules of their kind, and gives what the edit makes of them. */
  private async check(
    transaction: RecordedTransaction,
    edit: TransactionEdit,
    sender: EditSender,
  ): Promise<CheckedEdit> {
    const owner = { kind: 'user', id: sender.userId } as const;
    switch (edit.kind) {
      case 'income': {
        const { accountId } = moneyIn(transaction);
        const account = checkIncome(edit, sender, sender.now, accountId);
        const planned = incomePostings(edit, account, owner);
        return { planned, parties: [], onlyOnExpense: NOT_AN_EXPENSE };
      }
      case 'transfer': {
        const planned = transferPostings(edit, checkTransfer(edit, sender, sender.now), owner);
        return { planned, parties: [], onlyOnExpense: NOT_AN_EXPENSE };
      }
      case 'expense':
        return this.expense(transaction, edit, sender);
      case 'loan':
      case 'settlement':
        return this.loanOrSettlement(transaction, edit, sender);
    }
  }

  /** `check` for an Expense. */
  private async expense(
    transaction: RecordedTransaction,
    fields: ExpenseFields,
    sender: EditSender,
  ): Promise<CheckedEdit> {
    checkGroupStays(transaction, fields.groupId);
    const { userId, groups, now } = sender;
    const category = await this.categories.findById(fields.categoryId);
    const seen = { userId, groups, category };
    const checked = checkExpense(fields, sender, seen, now, moneyOut(transaction));
    const shares = sharesAfterEdit(transaction, fields, checked, this.random);
    const paidFrom = await findChosenAccount(this.users, checked.payer, checked.paidFrom);
    const { categoryId, merchant, split } = fields;
    return {
      planned: expensePostings(fields, checked, shares, paidFrom),
      parties: expenseParties(fields, checked, shares, paidFrom),
      onlyOnExpense: { categoryId, merchant, split },
    };
  }

  /** `check` for a Loan or a Settlement. */
  private async loanOrSettlement(
    transaction: RecordedTransaction,
    fields: LoanOrSettlementFields,
    sender: EditSender,
  ): Promise<CheckedEdit> {
    checkGroupStays(transaction, fields.groupId);
    const before = { from: moneyOut(transaction), to: moneyIn(transaction) };
    const checked = checkLoanOrSettlement(fields, sender, sender, sender.now, before);
    const sides = await withChosenAccounts(this.users, checked);
    return {
      planned: loanOrSettlementPostings(fields, sides),
      parties: loanOrSettlementParties(fields, sides),
      onlyOnExpense: NOT_AN_EXPENSE,
    };
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
