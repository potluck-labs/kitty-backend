import { describe, expect, it } from 'vitest';
import type { ChatLink } from '../../src/groups/domain/group.js';
import { DeleteTransaction } from '../../src/ledger/application/delete-transaction.js';
import type { RecordExpenseRequest } from '../../src/ledger/application/record-expense.js';
import type { RecordLoanOrSettlementRequest } from '../../src/ledger/application/record-loan-or-settlement.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { transactionBody } from '../../src/ledger/application/transaction-body.js';
import { matchKey } from '../../src/shared/match-key.js';
import { fixedClock } from '../support/fakes.js';
import { user, usersWhoRecord } from '../support/users-who-record.js';

/** When a Transaction is deleted. */
const LATER = new Date('2026-12-26T09:00:00.000Z');
/** The chat of Flat 3B. */
const FLAT_CHAT: ChatLink = { channel: 'telegram', chatId: '-1001', title: 'Flat 3B' };
/** Ana's private chat with the bot, whose id is her own in the Channel. */
const PRIVATE_CHAT = '1001';

const [ANA, BEN, CARA] = ['ana-in-3b', 'ben-in-3b', 'cara-in-3b'];
const [DAD, DEE] = ['dad-in-3b', 'dee-in-3b'];

/**
 * The Users of `usersWhoRecord`, with the Group Flat 3B of Ana, Ben, Cara, Dee, and the Placeholder
 * Member Dad. It has a chat, unless the test says otherwise. Dee has no identity in the Channel, so
 * nothing can reach her there.
 */
async function setUp({ chatLinks = [FLAT_CHAT] }: { chatLinks?: ChatLink[] } = {}) {
  const world = await usersWhoRecord();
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
    removeAs: async (userId: string, transactionId: string) => {
      const { users, groups, transactions, notifyParties, unitOfWork, random } = world;
      const before = outbox.all().length;
      await new DeleteTransaction(
        users,
        groups,
        transactions,
        notifyParties,
        unitOfWork,
        fixedClock(LATER),
        random,
      ).execute({ userId, transactionId, revision: 1, channel: 'telegram' });
      return outbox
        .all()
        .slice(before)
        .map(({ recipient, type, data }) => ({ recipient, type, data }));
    },
    /** What this User reads, as the contract's `Transaction`. */
    readAs: async (userId: string, transactionId: string) =>
      transactionBody(await world.getTransaction.execute({ userId, transactionId })),
    /** Each Notification as whom it goes to, its type, and its data. */
    written: () => outbox.all().map(({ recipient, type, data }) => ({ recipient, type, data })),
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

/** This User's Untracked money, as a Transaction shows it to them. */
function untrackedOf(userId: string) {
  return { id: `${userId}-untracked`, name: 'Untracked', is_untracked: true, is_closed: false };
}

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
  const BANK = { id: 'bank', name: 'Bank', is_untracked: false, is_closed: false };
  const between = {
    userId: 'ana',
    amount: 4000,
    groupId: 'flat-3b',
    accountId: undefined,
    note: null,
    happenedAt: undefined,
    channel: 'telegram',
    originChatId: undefined,
  } as const;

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

  it.each([
    {
      kind: 'a Loan',
      request: { ...between, kind: 'loan', lenderMemberId: ANA, borrowerMemberId: BEN },
      shown: { kind: 'loan', lender: ana, borrower: ben },
    },
    {
      kind: 'a Settlement',
      request: {
        ...between,
        kind: 'settlement',
        payerMemberId: ANA,
        payeeMemberId: BEN,
        balance: 'shared',
      },
      shown: { kind: 'settlement', payer: ana, payee: ben, balance: 'shared' },
    },
  ] as const)('go to the other side of $kind, whoever deletes it', async ({ request, shown }) => {
    for (const { by, deletedBy, recipient, account } of [
      { by: 'ana', deletedBy: ana, recipient: toBen, account: untrackedOf('ben') },
      { by: 'ben', deletedBy: ben, recipient: toAna, account: BANK },
    ]) {
      const { recordBetween, removeAs } = await setUp();
      const { id } = await recordBetween(request);

      const transaction = {
        ...shownOnAnyKind,
        id,
        amount: 4000,
        ...shown,
        my_account: account,
        deleted_at: DELETED_AT,
      };
      expect(await removeAs(by, id)).toEqual([
        { recipient, type: 'transaction_deleted', data: { transaction, deleted_by: deletedBy } },
      ]);
    }
  });

  it('are none when the other side is a Placeholder Member', async () => {
    const { recordBetween, removeAs } = await setUp();
    const { id } = await recordBetween({
      ...between,
      kind: 'loan',
      lenderMemberId: DAD,
      borrowerMemberId: ANA,
    });

    expect(await removeAs('ana', id)).toEqual([]);
  });

  it('are none for an Income or a Transfer', async () => {
    const { recordOwn, removeAs } = await setUp();

    for (const id of await recordOwn()) expect(await removeAs('ana', id)).toEqual([]);
  });
});
