import { describe, expect, it } from 'vitest';
import type { ChatLink } from '../../src/groups/domain/group.js';
import type { TransactionEdit } from '../../src/ledger/application/edit-transaction.js';
import type { RecordExpenseRequest } from '../../src/ledger/application/record-expense.js';
import type { RecordLoanOrSettlementRequest } from '../../src/ledger/application/record-loan-or-settlement.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { transactionBody } from '../../src/ledger/application/transaction-body.js';
import { matchKey } from '../../src/shared/match-key.js';
import { usersWhoEdit } from '../support/users-who-edit.js';
import { user } from '../support/users-who-record.js';

/** The chat of Flat 3B. */
const FLAT_CHAT: ChatLink = { channel: 'telegram', chatId: '-1001', title: 'Flat 3B' };
/** Ana's private chat with the bot, whose id is her own in the Channel. */
const PRIVATE_CHAT = '1001';

const [ANA, BEN, CARA] = ['ana-in-3b', 'ben-in-3b', 'cara-in-3b'];
const [DAD, DEE] = ['dad-in-3b', 'dee-in-3b'];

/**
 * The Users of `usersWhoEdit`, with the Group Flat 3B of Ana, Ben, Cara, Dee, and the Placeholder
 * Member Dad. It has a chat, unless the test says otherwise. Dee has no identity in the Channel, so
 * nothing can reach her there.
 */
async function setUp({ chatLinks = [FLAT_CHAT] }: { chatLinks?: ChatLink[] } = {}) {
  const world = await usersWhoEdit();
  const { repositories, categories, recordExpense, recordLoanOrSettlement, outbox } = world;
  await repositories.users.add(user('cara', '1005'));
  await repositories.users.add({ ...user('dee', '1006'), channelIdentities: [] });
  const member = (name: string) => ({
    id: `${name.toLowerCase()}-in-3b`,
    name,
    nameKey: matchKey(name),
  });
  await repositories.groups.add({
    id: 'flat-3b',
    name: 'Flat 3B',
    ownerUserId: 'ana',
    personalUserId: null,
    inviteCode: 'flat-3b-code',
    chatLinks,
    members: [
      { ...member('Ana'), userId: 'ana' },
      { ...member('Ben'), userId: 'ben' },
      { ...member('Cara'), userId: 'cara' },
      { ...member('Dee'), userId: 'dee' },
      { ...member('Dad'), userId: null, untrackedMoneyId: 'dad-untracked' },
    ],
  });
  const rent = { id: '3b-rent', groupId: 'flat-3b', name: 'Rent', nameKey: 'rent', sortOrder: 0 };
  await categories.add([rent]);
  /** Each Notification after the first ones, as whom it goes to, its type, and its data. */
  const written = (first = 0) =>
    outbox
      .all()
      .slice(first)
      .map(({ recipient, type, data }) => ({ recipient, type, data }));
  /** Gives only the Notifications that this work writes. */
  const writtenBy = async (work: () => Promise<unknown>) => {
    const first = outbox.all().length;
    await work();
    return written(first);
  };
  return {
    /** Ana records an Expense on Rent, which she paid from Bank, unless the test says otherwise. */
    record: (fields: Pick<RecordExpenseRequest, 'split'> & Partial<RecordExpenseRequest>) =>
      recordExpense.execute({
        userId: 'ana',
        amount: 3000,
        groupId: 'flat-3b',
        categoryId: '3b-rent',
        payerMemberId: ANA,
        accountId: undefined,
        merchant: null,
        note: null,
        happenedAt: undefined,
        channel: 'telegram',
        originChatId: PRIVATE_CHAT,
        ...fields,
      }),
    /** Ana records this Loan or Settlement there, in her private chat unless the test says otherwise. */
    recordBetween: (request: RecordLoanOrSettlementRequest, originChatId = PRIVATE_CHAT) =>
      recordLoanOrSettlement.execute({ ...request, originChatId }),
    /** Ana records an Income and a Transfer. */
    recordOwn: async () => {
      const { users, books, transactions, getTransaction, unitOfWork, clock, random } = world;
      const parts = [
        ...([users, books, transactions, getTransaction] as const),
        ...([unitOfWork, clock, random] as const),
      ] as const;
      const own = { userId: 'ana', amount: 100, note: null, happenedAt: undefined };
      const income = await new RecordIncome(...parts).execute({ ...own, accountId: 'bank' });
      const accounts = { fromAccountId: 'bank', toAccountId: 'cash' };
      const transfer = await new RecordTransfer(...parts).execute({ ...own, ...accounts });
      return [income.id, transfer.id];
    },
    /** This User deletes it, at revision 1. Gives only the Notifications that this wrote. */
    removeAs: (userId: string, transactionId: string, revision = 1) =>
      writtenBy(() =>
        world.deleteTransaction.execute({
          userId,
          transactionId,
          revision,
          channel: 'telegram',
        }),
      ),
    /** This User edits it, at revision 1. Gives only the Notifications that this wrote. */
    editAs: (userId: string, transactionId: string, edit: TransactionEdit, revision = 1) =>
      writtenBy(() =>
        world.editTransaction.execute({
          userId,
          transactionId,
          revision,
          channel: 'telegram',
          edit,
        }),
      ),
    /** What this User reads, as the contract's `Transaction`. */
    readAs: async (userId: string, transactionId: string) =>
      transactionBody(await world.getTransaction.execute({ userId, transactionId })),
    written,
  };
}

/** Among these Members. */
function equally(...memberIds: string[]) {
  return { kind: 'equal' as const, member_ids: memberIds };
}

const toAna = { kind: 'user', userId: 'ana', externalId: '1001' };
const toBen = { kind: 'user', userId: 'ben', externalId: '1002' };
const toCara = { kind: 'user', userId: 'cara', externalId: '1005' };

const ana = { id: ANA, name: 'Ana' };
const ben = { id: BEN, name: 'Ben' };
const cara = { id: CARA, name: 'Cara' };

/** What `GET /v1/transactions/{transaction_id}` shows every reader of any Transaction here. */
const shownOnAnyKind = {
  id: expect.any(String) as string,
  revision: 1,
  group: { id: 'flat-3b', name: 'Flat 3B' },
  recorded_by: ana,
  recorded_at: '2026-12-25T09:00:00.000Z',
  happened_at: '2026-12-25T09:00:00.000Z',
  happened_on: '2026-12-25',
  note: null,
  can_change: true,
  deleted_at: null,
};

/** What it shows every reader of an Expense of `record`. */
const shownToAll = {
  ...shownOnAnyKind,
  kind: 'expense',
  amount: 3000,
  category: { id: '3b-rent', name: 'Rent' },
  merchant: null,
};

/** Ana's Default Account, as a Transaction shows it to her. */
const BANK = { id: 'bank', name: 'Bank', is_untracked: false, is_closed: false };

/** This User's Untracked money, as a Transaction shows it to them. */
function untrackedOf(userId: string) {
  return { id: `${userId}-untracked`, name: 'Untracked', is_untracked: true, is_closed: false };
}

/** What an edit or a recording of a Loan or a Settlement between these two sends. */
const betweenThem = {
  amount: 4000,
  groupId: 'flat-3b',
  accountId: undefined,
  note: null,
  happenedAt: undefined,
};

/** What Ana's recording of one sends besides those fields. */
const sentByAna = { userId: 'ana', channel: 'telegram', originChatId: undefined } as const;

/** Both kinds, with their fields and what every reader sees of them, by which way the money goes. */
const BOTH_KINDS = [
  {
    kind: 'a Loan',
    fieldsOf: (from: string, to: string) =>
      ({ ...betweenThem, kind: 'loan', lenderMemberId: from, borrowerMemberId: to }) as const,
    shownOf: (from: object, to: object) => ({ kind: 'loan', lender: from, borrower: to }),
  },
  {
    kind: 'a Settlement',
    fieldsOf: (from: string, to: string) =>
      ({
        ...betweenThem,
        kind: 'settlement',
        payerMemberId: from,
        payeeMemberId: to,
        balance: 'shared',
      }) as const,
    shownOf: (from: object, to: object) => ({
      kind: 'settlement',
      payer: from,
      payee: to,
      balance: 'shared',
    }),
  },
];

describe('Notifications of a new Expense', () => {
  it('go to every other Party when it comes from a private chat', async () => {
    const { record, written } = await setUp();

    const { id } = await record({ split: equally(ANA, BEN, CARA) });

    const transaction = {
      ...shownToAll,
      id,
      payer: ana,
      split: equally(ANA, BEN, CARA),
      shares: [ana, ben, cara].map((member) => ({ member, amount: 1000 })),
      my_account: null,
    };
    expect(written()).toEqual([
      { recipient: toBen, type: 'transaction_recorded', data: { transaction, my_share: 1000 } },
      { recipient: toCara, type: 'transaction_recorded', data: { transaction, my_share: 1000 } },
    ]);
  });

  it('tell a Payer that the money went to their Untracked money, and nothing else', async () => {
    const { record, written } = await setUp();

    const { id } = await record({ payerMemberId: BEN, split: equally(ANA, BEN) });

    expect(written()).toEqual([
      {
        recipient: toBen,
        type: 'untracked_money_added',
        data: {
          transaction: {
            ...shownToAll,
            id,
            payer: ben,
            split: equally(ANA, BEN),
            shares: [ana, ben].map((member) => ({ member, amount: 1500 })),
            my_account: untrackedOf('ben'),
          },
          amount: 3000,
          direction: 'paid',
          my_share: 1500,
        },
      },
    ]);
  });

  it('are none when everyone sees the receipt in the linked chat', async () => {
    const { record, written } = await setUp();

    await record({ split: equally(ANA, BEN, CARA), originChatId: FLAT_CHAT.chatId });

    expect(written()).toEqual([]);
  });

  it('tell a Payer about their Untracked money when it comes from the linked chat too', async () => {
    const { record, written } = await setUp();
    const benPaid = { payerMemberId: BEN, split: equally(ANA, BEN) };

    const { id } = await record({ ...benPaid, originChatId: FLAT_CHAT.chatId });

    const transaction = {
      ...shownToAll,
      id,
      payer: ben,
      split: equally(ANA, BEN),
      shares: [ana, ben].map((member) => ({ member, amount: 1500 })),
      my_account: untrackedOf('ben'),
    };
    const data = { transaction, amount: 3000, direction: 'paid', my_share: 1500 };
    expect(written()).toEqual([{ recipient: toBen, type: 'untracked_money_added', data }]);
  });

  it('tell the Payer about their Untracked money, and the other Party what was recorded', async () => {
    const { record, written } = await setUp();

    const { id } = await record({ payerMemberId: BEN, split: equally(ANA, BEN, CARA) });

    const transaction = {
      ...shownToAll,
      id,
      payer: ben,
      split: equally(ANA, BEN, CARA),
      shares: [ana, ben, cara].map((member) => ({ member, amount: 1000 })),
    };
    expect(written()).toEqual([
      {
        recipient: toBen,
        type: 'untracked_money_added',
        data: {
          transaction: { ...transaction, my_account: untrackedOf('ben') },
          amount: 3000,
          direction: 'paid',
          my_share: 1000,
        },
      },
      {
        recipient: toCara,
        type: 'transaction_recorded',
        data: { transaction: { ...transaction, my_account: null }, my_share: 1000 },
      },
    ]);
  });

  it.each([
    { from: 'a chat, when the Group has none', chatLinks: [], originChatId: FLAT_CHAT.chatId },
    { from: 'nowhere, when the Group has no chat', chatLinks: [], originChatId: undefined },
    { from: 'no chat that the Channel names', chatLinks: [FLAT_CHAT], originChatId: undefined },
    { from: 'a chat that is not the linked one', chatLinks: [FLAT_CHAT], originChatId: '-1002' },
  ])('go to every other Party when it comes from $from', async ({ chatLinks, originChatId }) => {
    const { record, written } = await setUp({ chatLinks });

    await record({ split: equally(ANA, BEN, CARA), originChatId });

    expect(written()).toMatchObject([
      { recipient: toBen, type: 'transaction_recorded', data: { my_share: 1000 } },
      { recipient: toCara, type: 'transaction_recorded', data: { my_share: 1000 } },
    ]);
  });

  it('are none for a Placeholder Member who paid', async () => {
    const { record, written } = await setUp();

    await record({ payerMemberId: DAD, split: equally(ANA, BEN) });

    expect(written()).toMatchObject([
      {
        recipient: toBen,
        type: 'transaction_recorded',
        data: { transaction: { payer: { id: DAD }, my_account: null }, my_share: 1500 },
      },
    ]);
  });

  it('are none for a Placeholder Member with a Share', async () => {
    const { record, written } = await setUp();

    await record({ split: equally(ANA, BEN, DAD) });

    expect(written()).toMatchObject([{ recipient: toBen, data: { my_share: 1000 } }]);
  });

  it('are none for a User with no identity in the Channel, who paid or has a Share', async () => {
    const { record, written } = await setUp();

    await record({ payerMemberId: DEE, split: equally(ANA, BEN, DEE) });

    expect(written()).toMatchObject([
      { recipient: toBen, type: 'transaction_recorded', data: { my_share: 1000 } },
    ]);
  });

  it('give a Payer with no Share a null one', async () => {
    const { record, written } = await setUp();

    await record({ payerMemberId: BEN, split: equally(ANA) });

    expect(written()).toMatchObject([
      {
        recipient: toBen,
        type: 'untracked_money_added',
        data: { amount: 3000, direction: 'paid', my_share: null },
      },
    ]);
  });

  it('are none for a Member whose Share is zero, who is no Party', async () => {
    const { record, written } = await setUp();
    const shares = [
      { member_id: BEN, amount: 0 },
      { member_id: CARA, amount: 3000 },
    ];

    await record({ split: { kind: 'exact', shares } });

    expect(written()).toMatchObject([{ recipient: toCara, data: { my_share: 3000 } }]);
  });

  it('are none for a sender who is not a Party, but go to every Party', async () => {
    const { record, written } = await setUp();

    await record({ payerMemberId: BEN, split: equally(BEN, CARA) });

    expect(written()).toMatchObject([
      { recipient: toBen, type: 'untracked_money_added', data: { my_share: 1500 } },
      { recipient: toCara, type: 'transaction_recorded', data: { my_share: 1500 } },
    ]);
  });

  it('are none for a sender whose own Untracked money paid', async () => {
    const { record, written } = await setUp();

    const { myAccount } = await record({
      userId: 'cara',
      payerMemberId: CARA,
      split: equally(CARA),
    });

    expect(myAccount).toMatchObject({ isUntracked: true });
    expect(written()).toEqual([]);
  });

  it('never hold an Account of anyone but the recipient', async () => {
    const { record, written } = await setUp();

    // Paid from Ana's Bank, from the Untracked money of Ben, and from that of Dad.
    for (const payerMemberId of [ANA, BEN, DAD]) {
      await record({ payerMemberId, split: equally(ANA, BEN, CARA, DAD) });
    }

    const accountIds = [
      ...['bank', 'cash', 'old', 'savings'],
      ...['ana', 'ben', 'cara', 'dad'].map((id) => `${id}-untracked`),
    ];
    const held = written().map(({ recipient, data }) => ({
      recipient,
      accounts: accountIds.filter((id) => JSON.stringify(data).includes(`"${id}"`)),
    }));
    expect(held).toEqual([
      { recipient: toBen, accounts: [] },
      { recipient: toCara, accounts: [] },
      { recipient: toBen, accounts: ['ben-untracked'] },
      { recipient: toCara, accounts: [] },
      { recipient: toBen, accounts: [] },
      { recipient: toCara, accounts: [] },
    ]);
  });
});

describe('Notifications of a new Loan or Settlement', () => {
  const byAna = {
    userId: 'ana',
    amount: 4000,
    groupId: 'flat-3b',
    accountId: undefined,
    note: null,
    happenedAt: undefined,
    channel: 'telegram',
    originChatId: undefined,
  } as const;
  const loan = (lenderMemberId: string, borrowerMemberId: string) =>
    ({ ...byAna, kind: 'loan', lenderMemberId, borrowerMemberId }) as const;
  const settlement = (
    payerMemberId: string,
    payeeMemberId: string,
    balance: 'shared' | 'loan' = 'shared',
  ) => ({ ...byAna, kind: 'settlement', payerMemberId, payeeMemberId, balance }) as const;

  // The other side always moves on their Untracked money, so where it was recorded changes nothing.
  describe.each([
    { from: 'a private chat', originChatId: PRIVATE_CHAT },
    { from: 'the linked chat', originChatId: FLAT_CHAT.chatId },
  ])('recorded in $from', ({ originChatId }) => {
    it.each([
      {
        who: 'a borrower',
        request: loan(ANA, BEN),
        shown: { kind: 'loan', lender: ana, borrower: ben },
        direction: 'received',
      },
      {
        who: 'a lender',
        request: loan(BEN, ANA),
        shown: { kind: 'loan', lender: ben, borrower: ana },
        direction: 'paid',
      },
      {
        who: 'a payee',
        request: settlement(ANA, BEN, 'shared'),
        shown: { kind: 'settlement', payer: ana, payee: ben, balance: 'shared' },
        direction: 'received',
      },
      {
        who: 'a payer',
        request: settlement(BEN, ANA, 'loan'),
        shown: { kind: 'settlement', payer: ben, payee: ana, balance: 'loan' },
        direction: 'paid',
      },
    ])(
      'tell $who that their Untracked money moved, and nobody else anything',
      async ({ request, shown, direction }) => {
        const { recordBetween, written } = await setUp();

        const { id } = await recordBetween(request, originChatId);

        expect(written()).toEqual([
          {
            recipient: toBen,
            type: 'untracked_money_added',
            data: {
              transaction: {
                ...shownOnAnyKind,
                id,
                amount: 4000,
                ...shown,
                my_account: untrackedOf('ben'),
              },
              amount: 4000,
              direction,
              my_share: null,
            },
          },
        ]);
      },
    );

    it.each([
      { side: 'a borrower', request: loan(ANA, DAD) },
      { side: 'a lender', request: loan(DAD, ANA) },
      { side: 'a payee', request: settlement(ANA, DAD) },
      { side: 'a payer', request: settlement(DAD, ANA) },
    ])('are none for a Placeholder Member who is $side', async ({ request }) => {
      const { recordBetween, written } = await setUp();

      await recordBetween(request, originChatId);

      expect(written()).toEqual([]);
    });
  });
});

describe('Notifications of a deleted Transaction', () => {
  const DELETED_AT = '2026-12-26T09:00:00.000Z';
  it('go to every other Party of an Expense, each with what they read after the delete', async () => {
    const { record, removeAs, readAs } = await setUp();
    const split = equally(ANA, BEN, CARA);
    const { id } = await record({ split });

    const written = await removeAs('ben', id);

    const transaction = {
      ...shownToAll,
      id,
      payer: ana,
      split,
      shares: [ana, ben, cara].map((member) => ({ member, amount: 1000 })),
      deleted_at: DELETED_AT,
    };
    const type = 'transaction_deleted';
    expect(written).toEqual([
      {
        recipient: toAna,
        type,
        data: { transaction: { ...transaction, my_account: BANK }, deleted_by: ben },
      },
      {
        recipient: toCara,
        type,
        data: { transaction: { ...transaction, my_account: null }, deleted_by: ben },
      },
    ]);
    expect(written.map(({ data }) => 'transaction' in data && data.transaction)).toEqual([
      await readAs('ana', id),
      await readAs('cara', id),
    ]);
  });

  it('go to who recorded an Expense and is no Party, but not to a Placeholder Member', async () => {
    const { record, removeAs } = await setUp();
    const { id } = await record({ payerMemberId: BEN, split: equally(BEN, DAD) });

    const data = {
      transaction: {
        ...shownToAll,
        id,
        payer: ben,
        split: equally(BEN, DAD),
        shares: [ben, { id: DAD, name: 'Dad' }].map((member) => ({ member, amount: 1500 })),
        my_account: null,
        deleted_at: DELETED_AT,
      },
      deleted_by: ben,
    };
    expect(await removeAs('ben', id)).toEqual([
      { recipient: toAna, type: 'transaction_deleted', data },
    ]);
  });

  it('are none for who deleted it, for a Member who is no Party, or with no identity', async () => {
    const { record, removeAs } = await setUp();
    const { id } = await record({ payerMemberId: DAD, split: equally(ANA, BEN, DEE) });

    expect(await removeAs('ana', id)).toMatchObject([
      { recipient: toBen, type: 'transaction_deleted', data: { deleted_by: ana } },
    ]);
  });

  describe.each(BOTH_KINDS)('of $kind', ({ fieldsOf, shownOf }) => {
    it.each([
      { by: 'ana', deletedBy: ana, recipient: toBen, account: untrackedOf('ben') },
      { by: 'ben', deletedBy: ben, recipient: toAna, account: BANK },
    ])(
      'go to the other side when $by deletes it',
      async ({ by, deletedBy, recipient, account }) => {
        const { recordBetween, removeAs } = await setUp();
        const { id } = await recordBetween({ ...fieldsOf(ANA, BEN), ...sentByAna });

        const transaction = {
          ...shownOnAnyKind,
          id,
          amount: 4000,
          ...shownOf(ana, ben),
          my_account: account,
          deleted_at: DELETED_AT,
        };
        expect(await removeAs(by, id)).toEqual([
          { recipient, type: 'transaction_deleted', data: { transaction, deleted_by: deletedBy } },
        ]);
      },
    );

    it('go to who recorded it and is on no side, but not to a Placeholder Member', async () => {
      const { recordBetween, editAs, removeAs } = await setUp();
      const { id } = await recordBetween({ ...fieldsOf(ANA, BEN), ...sentByAna });
      await editAs('ben', id, fieldsOf(DAD, BEN));

      const transaction = {
        ...shownOnAnyKind,
        id,
        revision: 2,
        amount: 4000,
        ...shownOf({ id: DAD, name: 'Dad' }, ben),
        my_account: null,
        can_change: false,
        deleted_at: DELETED_AT,
      };
      expect(await removeAs('ben', id, 2)).toEqual([
        { recipient: toAna, type: 'transaction_deleted', data: { transaction, deleted_by: ben } },
      ]);
    });

    it('are none when the other side is a Placeholder Member', async () => {
      const { recordBetween, removeAs } = await setUp();
      const { id } = await recordBetween({ ...fieldsOf(DAD, ANA), ...sentByAna });

      expect(await removeAs('ana', id)).toEqual([]);
    });
  });

  it('are none for an Income or a Transfer', async () => {
    const { recordOwn, removeAs } = await setUp();

    for (const id of await recordOwn()) expect(await removeAs('ana', id)).toEqual([]);
  });
});

/** The fields of `record`, as an edit sends them. */
function expense(
  fields: Pick<RecordExpenseRequest, 'split'> & Partial<RecordExpenseRequest>,
): TransactionEdit {
  return {
    kind: 'expense',
    amount: 3000,
    groupId: 'flat-3b',
    categoryId: '3b-rent',
    payerMemberId: ANA,
    accountId: undefined,
    merchant: null,
    note: null,
    happenedAt: undefined,
    ...fields,
  };
}

describe('Notifications of an edited Expense', () => {
  it('go to every other Party when the Payer picks an Account, though they see no change', async () => {
    const { record, editAs } = await setUp();
    const benPaid = { payerMemberId: BEN, split: equally(ANA, BEN, CARA) };
    const { id } = await record(benPaid);

    const written = await editAs('ben', id, expense({ ...benPaid, accountId: 'savings' }));

    const previous = {
      ...shownToAll,
      id,
      payer: ben,
      split: equally(ANA, BEN, CARA),
      shares: [ana, ben, cara].map((member) => ({ member, amount: 1000 })),
      my_account: null,
    };
    const data = { previous, current: { ...previous, revision: 2 }, edited_by: ben };
    expect(written).toEqual([
      { recipient: toAna, type: 'transaction_edited', data },
      { recipient: toCara, type: 'transaction_edited', data },
    ]);
  });

  it('tell a new Payer about their Untracked money, and another Party about the edit', async () => {
    const { record, editAs } = await setUp();
    const split = equally(ANA, BEN, CARA);
    const { id } = await record({ split });

    const written = await editAs('ana', id, expense({ split, payerMemberId: BEN }));

    const previous = {
      ...shownToAll,
      id,
      payer: ana,
      split,
      shares: [ana, ben, cara].map((member) => ({ member, amount: 1000 })),
      my_account: null,
    };
    const current = { ...previous, revision: 2, payer: ben };
    expect(written).toEqual([
      {
        recipient: toBen,
        type: 'untracked_money_added',
        data: {
          transaction: { ...current, my_account: untrackedOf('ben') },
          amount: 3000,
          direction: 'paid',
          my_share: 1000,
        },
      },
      {
        recipient: toCara,
        type: 'transaction_edited',
        data: { previous, current, edited_by: ana },
      },
    ]);
  });

  it('go to a Member who is taken out of the Split, and to the Payer', async () => {
    const { record, editAs } = await setUp();
    const { id } = await record({ split: equally(ANA, BEN, CARA) });

    const written = await editAs('ben', id, expense({ split: equally(ANA, BEN) }));

    const same = { ...shownToAll, id, payer: ana };
    const previous = {
      ...same,
      split: equally(ANA, BEN, CARA),
      shares: [ana, ben, cara].map((member) => ({ member, amount: 1000 })),
    };
    const current = {
      ...same,
      revision: 2,
      split: equally(ANA, BEN),
      shares: [ana, ben].map((member) => ({ member, amount: 1500 })),
    };
    expect(written).toEqual([
      {
        recipient: toAna,
        type: 'transaction_edited',
        data: {
          previous: { ...previous, my_account: BANK },
          current: { ...current, my_account: BANK },
          edited_by: ben,
        },
      },
      {
        recipient: toCara,
        type: 'transaction_edited',
        data: {
          previous: { ...previous, my_account: null },
          current: { ...current, my_account: null },
          edited_by: ben,
        },
      },
    ]);
  });

  it('go to who recorded it and is no Party, but not to a Placeholder Member', async () => {
    const { record, editAs } = await setUp();
    const benPaid = { payerMemberId: BEN, split: equally(BEN, DAD) };
    const { id } = await record(benPaid);

    const written = await editAs('ben', id, expense({ ...benPaid, amount: 5000 }));

    const dad = { id: DAD, name: 'Dad' };
    const previous = {
      ...shownToAll,
      id,
      payer: ben,
      split: equally(BEN, DAD),
      shares: [ben, dad].map((member) => ({ member, amount: 1500 })),
      my_account: null,
    };
    const current = {
      ...previous,
      revision: 2,
      amount: 5000,
      shares: [ben, dad].map((member) => ({ member, amount: 2500 })),
    };
    expect(written).toEqual([
      {
        recipient: toAna,
        type: 'transaction_edited',
        data: { previous, current, edited_by: ben },
      },
    ]);
  });

  it('tell a Payer who stays on their Untracked money about the edit, not about the money', async () => {
    const { record, editAs } = await setUp();
    const benPaid = { payerMemberId: BEN, split: equally(ANA, BEN) };
    const { id } = await record(benPaid);

    const written = await editAs('ana', id, expense({ ...benPaid, amount: 5000 }));

    const my_account = untrackedOf('ben');
    expect(written).toMatchObject([
      {
        recipient: toBen,
        type: 'transaction_edited',
        data: {
          previous: { revision: 1, amount: 3000, my_account },
          current: { revision: 2, amount: 5000, my_account },
          edited_by: ana,
        },
      },
    ]);
  });

  it('tell a Member who gets a Share about the edit', async () => {
    const { record, editAs } = await setUp();
    const { id } = await record({ split: equally(ANA) });

    const written = await editAs('ana', id, expense({ split: equally(ANA, BEN) }));

    expect(written).toMatchObject([
      {
        recipient: toBen,
        type: 'transaction_edited',
        // Any Member can read an Expense, but only who recorded it and its Parties can change it.
        data: {
          previous: { payer: ana, my_account: null, can_change: false },
          current: { payer: ana, my_account: null, can_change: true },
        },
      },
    ]);
  });

  it('are none for a Party of an older revision only', async () => {
    const { record, editAs } = await setUp();
    const { id } = await record({ split: equally(ANA, BEN, CARA) });
    const withoutCara = expense({ split: equally(ANA, BEN) });
    await editAs('ana', id, withoutCara);

    const written = await editAs('ana', id, { ...withoutCara, amount: 5000 }, 2);

    expect(written).toMatchObject([{ recipient: toBen, type: 'transaction_edited' }]);
  });

  it.each([
    { who: 'the sender', payerMemberId: BEN },
    { who: 'a Placeholder Member', payerMemberId: DAD },
    { who: 'a User with no identity in the Channel', payerMemberId: DEE },
  ])('are none for a new Payer who is $who', async ({ payerMemberId }) => {
    const { record, editAs } = await setUp();
    const split = equally(ANA, BEN);
    const { id } = await record({ split });

    const written = await editAs('ben', id, expense({ split, payerMemberId }));

    expect(written).toMatchObject([{ recipient: toAna, type: 'transaction_edited' }]);
  });

  it('are none for an Income or a Transfer', async () => {
    const { recordOwn, editAs } = await setUp();
    const [income = '', transfer = ''] = await recordOwn();
    const own = { amount: 200, note: null, happenedAt: undefined };
    const accounts = { fromAccountId: 'bank', toAccountId: 'cash' };

    expect(await editAs('ana', income, { kind: 'income', ...own, accountId: 'bank' })).toEqual([]);
    expect(await editAs('ana', transfer, { kind: 'transfer', ...own, ...accounts })).toEqual([]);
  });
});

describe.each(BOTH_KINDS)('Notifications of $kind that is edited', ({ fieldsOf, shownOf }) => {
  /** Ana recorded that this Member gave the money to that one. */
  async function recorded(from: string, to: string) {
    const world = await setUp();
    const { id } = await world.recordBetween({ ...fieldsOf(from, to), ...sentByAna });
    return { ...world, id, shown: { ...shownOnAnyKind, id, amount: 4000 } };
  }

  it('tell a new receiver about their Untracked money, and the one before about the edit', async () => {
    const { id, shown, editAs } = await recorded(ANA, BEN);

    const written = await editAs('ana', id, fieldsOf(ANA, CARA));

    const current = { ...shown, revision: 2, ...shownOf(ana, cara) };
    expect(written).toEqual([
      {
        recipient: toBen,
        type: 'transaction_edited',
        data: {
          previous: { ...shown, ...shownOf(ana, ben), my_account: untrackedOf('ben') },
          current: { ...current, my_account: null, can_change: false },
          edited_by: ana,
        },
      },
      {
        recipient: toCara,
        type: 'untracked_money_added',
        data: {
          transaction: { ...current, my_account: untrackedOf('cara') },
          amount: 4000,
          direction: 'received',
          my_share: null,
        },
      },
    ]);
  });

  it('tell a new giver about their Untracked money, and who recorded it that they are off it', async () => {
    const { id, shown, editAs } = await recorded(ANA, BEN);

    const written = await editAs('ben', id, fieldsOf(CARA, BEN));

    const current = { ...shown, revision: 2, ...shownOf(cara, ben) };
    expect(written).toEqual([
      {
        recipient: toAna,
        type: 'transaction_edited',
        data: {
          previous: { ...shown, ...shownOf(ana, ben), my_account: BANK },
          current: { ...current, my_account: null, can_change: false },
          edited_by: ben,
        },
      },
      {
        recipient: toCara,
        type: 'untracked_money_added',
        data: {
          transaction: { ...current, my_account: untrackedOf('cara') },
          amount: 4000,
          direction: 'paid',
          my_share: null,
        },
      },
    ]);
  });

  it.each([
    { side: 'giver', from: BEN, to: ANA, shown: shownOf(ben, ana) },
    { side: 'receiver', from: ANA, to: BEN, shown: shownOf(ana, ben) },
  ])(
    'tell a $side who stays on their Untracked money about the edit',
    async ({ from, to, shown: sides }) => {
      const { id, shown, editAs } = await recorded(from, to);

      const written = await editAs('ana', id, { ...fieldsOf(from, to), amount: 2500 });

      const previous = { ...shown, ...sides, my_account: untrackedOf('ben') };
      expect(written).toEqual([
        {
          recipient: toBen,
          type: 'transaction_edited',
          data: {
            previous,
            current: { ...previous, revision: 2, amount: 2500 },
            edited_by: ana,
          },
        },
      ]);
    },
  );

  it('go to the other side when only an Account changed, though they see no change', async () => {
    const { id, shown, editAs } = await recorded(ANA, BEN);

    const written = await editAs('ben', id, { ...fieldsOf(ANA, BEN), accountId: 'savings' });

    const previous = { ...shown, ...shownOf(ana, ben), my_account: BANK };
    expect(written).toEqual([
      {
        recipient: toAna,
        type: 'transaction_edited',
        data: { previous, current: { ...previous, revision: 2 }, edited_by: ben },
      },
    ]);
  });

  it('tell the other side only about their Untracked money when the two swap', async () => {
    const { id, shown, editAs } = await recorded(ANA, BEN);

    const written = await editAs('ana', id, fieldsOf(BEN, ANA));

    expect(written).toEqual([
      {
        recipient: toBen,
        type: 'untracked_money_added',
        data: {
          transaction: {
            ...shown,
            revision: 2,
            ...shownOf(ben, ana),
            my_account: untrackedOf('ben'),
          },
          amount: 4000,
          direction: 'paid',
          my_share: null,
        },
      },
    ]);
  });

  it.each([
    { who: 'a Placeholder Member', memberId: DAD },
    { who: 'a User with no identity in the Channel', memberId: DEE },
  ])('are none for $who who is new on a side', async ({ memberId }) => {
    const { id, editAs } = await recorded(ANA, BEN);

    expect(await editAs('ana', id, fieldsOf(ANA, memberId))).toMatchObject([
      { recipient: toBen, type: 'transaction_edited' },
    ]);
  });
});

describe('Notifications of an edit', () => {
  it('never hold an Account of anyone but the recipient, before or after', async () => {
    const { record, recordBetween, editAs } = await setUp();
    const everyone = equally(ANA, BEN, CARA, DAD);
    const accountIds = [
      ...['bank', 'cash', 'old', 'savings'],
      ...['ana', 'ben', 'cara', 'dad'].map((id) => `${id}-untracked`),
    ];
    const held = (written: Awaited<ReturnType<typeof editAs>>) =>
      written.map(({ recipient, data }) => ({
        recipient,
        accounts: accountIds.filter((id) => JSON.stringify(data).includes(`"${id}"`)),
      }));

    // Paid from Ana's Bank, then from Ben's Untracked money, his Savings, and Dad's Untracked money.
    const { id } = await record({ split: everyone });
    const benPaid = expense({ split: everyone, payerMemberId: BEN });
    const benPicks = expense({ split: everyone, payerMemberId: BEN, accountId: 'savings' });
    const dadPaid = expense({ split: everyone, payerMemberId: DAD });
    expect(held(await editAs('cara', id, benPaid))).toEqual([
      { recipient: toAna, accounts: ['bank'] },
      { recipient: toBen, accounts: ['ben-untracked'] },
    ]);
    expect(held(await editAs('ben', id, benPicks, 2))).toEqual([
      { recipient: toAna, accounts: [] },
      { recipient: toCara, accounts: [] },
    ]);
    expect(held(await editAs('ana', id, dadPaid, 3))).toEqual([
      { recipient: toBen, accounts: ['savings'] },
      { recipient: toCara, accounts: [] },
    ]);

    // From Ana's Bank to Ben's Untracked money, then from Cara's Untracked money to his Savings.
    const loan = { ...betweenThem, kind: 'loan', borrowerMemberId: BEN } as const;
    const { id: loanId } = await recordBetween({
      ...loan,
      userId: 'ana',
      lenderMemberId: ANA,
      channel: 'telegram',
      originChatId: undefined,
    });
    const fromCara = { ...loan, lenderMemberId: CARA, accountId: 'savings' };
    expect(held(await editAs('ben', loanId, fromCara))).toEqual([
      { recipient: toAna, accounts: ['bank'] },
      { recipient: toCara, accounts: ['cara-untracked'] },
    ]);
  });
});
