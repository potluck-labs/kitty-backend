import { Console } from 'node:console';
import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Random, systemRandom } from '../../src/shared/random.js';
import { callOperation } from '../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../support/app.js';
import { contract } from '../support/contract.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/**
 * What the Log rule and `createLogger` keep out of the logs, as the flows below send it. No log
 * line has one of these by chance, so finding one means it leaked, and none is part of another.
 * Amounts are in cents, and longer than a process id or a duration. None can be the first digits of
 * a timestamp in milliseconds.
 */
const LISTED_VALUES = {
  telegramId: '7319024586',
  username: 'quokka_zebulon',
  firstName: 'Zebulonia',
  accountName: 'Wombatkasse',
  openingBalance: 6481937254,
  otherAccountName: 'Numbatkasse',
  otherOpeningBalance: 5329861473,
  timeZone: 'Pacific/Chatham',
  categoryName: 'Entertainment',
  merchant: 'Pangolinotti',
  note: 'echidna-lasagne',
  expenseAmount: 8273645191,
  sharedExpenseAmount: 9405172836,
  ownShare: 2759384016,
  otherShare: 5863194207,
  placeholderShare: 782594613,
  sharedCategoryName: 'Groceries',
  loanAmount: 6170358294,
  loanNote: 'kakapo-fahrkarte',
  settlementAmount: 1947263805,
  settlementNote: 'axolotl-pfand',
  // What the joiner owes the owner in the end: `otherShare` - `ownShare` - `settlementAmount`.
  sharedBalance: 1156546386,
  editedExpenseAmount: 7682387382,
  editedOwnShare: 3816049275,
  editedOtherShare: 2490517638,
  editedPlaceholderShare: 1375820469,
  editedCategoryName: 'Household',
  editedMerchant: 'Okapinosti',
  editedNote: 'tapir-tiramisu',
  editedLoanAmount: 4539026187,
  editedLoanNote: 'narwal-zugticket',
  incomeAmount: 7462918353,
  transferAmount: 3918274657,
  otherTelegramId: '8460135792',
  otherUsername: 'bandicoot_ottilie',
  otherFirstName: 'Ottiliana',
  placeholderName: 'Opawilhelm',
  groupName: 'Gezelligheim',
  chatId: '-1002847561930',
  chatTitle: 'Dachsbauten',
  otherChatId: '-1009173526480',
  otherChatTitle: 'Murmeltierhof',
  unlinkedChatId: '-1006382914750',
};

/** The codes that the backend made in the flow, which the logs must not hold either. */
const issuedCodes: { inviteCode?: string; linkCode?: string } = {};
const CODE_NAMES = ['inviteCode', 'linkCode'] as const;

/** The code that the backend made in the flow. It throws when the flow didn't keep it. */
function issuedCode(name: (typeof CODE_NAMES)[number]): string {
  const code = issuedCodes[name];
  if (!code) throw new Error(`The flow kept no ${name}, so nothing looks for it.`);
  return code;
}

interface Person {
  telegramId: string;
  username: string;
}

/** Records everything, and makes the Groups. */
const OWNER: Person = LISTED_VALUES;
/** Joins a Group. */
const JOINER: Person = {
  telegramId: LISTED_VALUES.otherTelegramId,
  username: LISTED_VALUES.otherUsername,
};

/**
 * Every key a line of the flows may have, each with a plain value: the logger's own, and those of
 * the line about a request.
 */
const LINE_KEYS = [
  'level',
  'pid',
  'timestamp',
  'context',
  'message',
  'method',
  'route',
  'status',
  'duration_ms',
];

/**
 * The names of the listed values that these log lines hold. It finds a name in any case, since a
 * match key is in lower case, and an amount with or without separators, such as 9081726,
 * 90817.26, or 90.817,26.
 */
function leaksIn(lines: readonly string[]): string[] {
  const log = lines
    .join('\n')
    .toLowerCase()
    .replace(/(?<=\d)[.,](?=\d)/g, '');
  const codes = CODE_NAMES.map((name) => [name, issuedCode(name)] as const);
  return [...Object.entries(LISTED_VALUES), ...codes]
    .filter(([, value]) => log.includes(String(value).toLowerCase()))
    .map(([name]) => name);
}

/** The contract's routes as the request log writes them, such as `/v1/chats/:chat_id`. */
const ROUTES = contract.operations.map(({ path }) => path.replace(/\{(\w+)\}/g, ':$1'));

/**
 * What these log lines hold that looks like a URL, a path, or a query string, and is no route of
 * the contract. The start of a route is fine too, since Nest logs the path of each controller.
 */
function urlsIn(lines: readonly string[]): string[] {
  return lines
    .flatMap((line) => line.match(/[^\s"{},()]*[/?][^\s"{},()]*/g) ?? [])
    .filter((text) => !ROUTES.some((route) => `${route}/`.startsWith(text.replace(/\/?$/, '/'))));
}

/**
 * What these log lines hold that can be a request or response body: another key, an object, or an
 * object or list written as text. Nest logs each route as `{/v1/groups, POST}`, so a brace before
 * a path is fine.
 */
function bodiesIn(lines: readonly string[]): string[] {
  return lines.flatMap((line) =>
    Object.entries(JSON.parse(line) as Record<string, unknown>)
      .filter(
        ([key, value]) =>
          !LINE_KEYS.includes(key) ||
          (typeof value === 'object' && value !== null) ||
          (typeof value === 'string' && /\{(?!\/)|\[/.test(value)),
      )
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
  );
}

/** The ways a message could write a listed value: text as it is, and an amount in cents or euros. */
function waysToWrite(value: string | number): string[] {
  if (typeof value === 'string') return [value];
  const euros = (locale: string, useGrouping: boolean) =>
    (value / 100).toLocaleString(locale, { useGrouping, minimumFractionDigits: 2 });
  return [
    String(value),
    euros('en', false),
    euros('de', false),
    euros('en', true),
    euros('de', true),
  ];
}

describe('logs', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  const lines: string[] = [];
  /** What each request of the flows sent and got, so a test can show that a value was in there. */
  const traffic: string[] = [];
  /** While it is there, making an id throws the error it gives. */
  let newError: (() => Error) | undefined;
  const random: Random = {
    bytes: (length) => {
      if (newError !== undefined) throw newError();
      return systemRandom.bytes(length);
    },
  };

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    // The logger writes errors to stderr, and everything else to stdout.
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk: string | Uint8Array) => {
        lines.push(...String(chunk).split('\n').filter(Boolean));
        return true;
      });
    }
    // Vitest's own console never reaches those streams, as `console.log` in production does.
    vi.stubGlobal('console', new Console(process.stdout, process.stderr));
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres), random });
    await recordEverything();
    await shareMoney(await shareGroups());
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await app.close();
    await postgres.stop();
  });

  let nextKey = 1;

  /** Sends requests from this person, each of which must get the status it is given. */
  function sendAs({ telegramId, username }: Person) {
    return async (
      operationId: string,
      status: number,
      body?: object,
      params: Record<string, string> = {},
      revision?: number,
    ) => {
      const { takesIdempotencyKey } = contract.operation(operationId);
      const response = await callOperation(app, operationId, {
        params,
        headers: {
          Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
          'Kitty-Actor': telegramId,
          'Kitty-Actor-Username': username,
          ...(takesIdempotencyKey && { 'Idempotency-Key': `tg:${telegramId}:${nextKey++}` }),
          ...(revision !== undefined && { 'If-Match': `"${revision}"` }),
        },
        ...(body && { body }),
      });
      expect(response.status, operationId).toBe(status);
      traffic.push(JSON.stringify([telegramId, username, params, body, response.body]));
      return response.body as unknown;
    };
  }

  /**
   * Signs up, makes two Accounts, and sets a time zone. Then it records one Transaction of each
   * kind, and reads the last one.
   */
  async function recordEverything() {
    const send = sendAs(OWNER);

    await send('getHealth', 200);
    await send('createUser', 201, { notice_version: 1, first_name: LISTED_VALUES.firstName });
    const account = (await send('createAccount', 201, {
      name: LISTED_VALUES.accountName,
      opening_balance: LISTED_VALUES.openingBalance,
    })) as { id: string };
    const otherAccount = (await send('createAccount', 201, {
      name: LISTED_VALUES.otherAccountName,
      opening_balance: LISTED_VALUES.otherOpeningBalance,
    })) as { id: string };
    await send('setTimeZone', 204, { time_zone: LISTED_VALUES.timeZone });
    const { groups } = (await send('getDirectory', 200)) as {
      groups: {
        id: string;
        members: { id: string }[];
        categories: { id: string; name: string }[];
      }[];
    };
    const [group] = groups;
    const me = group?.members[0]?.id;
    await send('createTransaction', 201, {
      kind: 'expense',
      amount: LISTED_VALUES.expenseAmount,
      group_id: group?.id,
      category_id: group?.categories.find(({ name }) => name === LISTED_VALUES.categoryName)?.id,
      payer_member_id: me,
      account_id: account.id,
      split: { kind: 'equal', member_ids: [me] },
      merchant: LISTED_VALUES.merchant,
      note: LISTED_VALUES.note,
    });
    await send('createTransaction', 201, {
      kind: 'income',
      amount: LISTED_VALUES.incomeAmount,
      account_id: account.id,
    });
    const transfer = (await send('createTransaction', 201, {
      kind: 'transfer',
      amount: LISTED_VALUES.transferAmount,
      from_account_id: account.id,
      to_account_id: otherAccount.id,
    })) as { id: string };
    await send('getTransaction', 200, undefined, { transaction_id: transfer.id });
  }

  /**
   * The owner, who is signed up, makes a Group by name and one from a chat. Someone else signs up
   * and joins the first one, which then gets a Placeholder Member and a chat. After that, each of
   * these writes is refused once, and so is looking up a chat with no link. At last, the joiner
   * unlinks the chat of the first Group, but may not unlink the other one's. It gives the first
   * Group and its three Members.
   */
  async function shareGroups() {
    const sendAsOwner = sendAs(OWNER);
    const sendAsJoiner = sendAs(JOINER);
    const signUp = { notice_version: 1, first_name: LISTED_VALUES.otherFirstName };
    const chat = { chat_id: LISTED_VALUES.chatId, title: LISTED_VALUES.chatTitle };
    const placeholder = { name: LISTED_VALUES.placeholderName };

    await sendAsJoiner('createUser', 201, signUp);
    const group = (await sendAsOwner('createGroup', 201, { name: LISTED_VALUES.groupName })) as {
      id: string;
      members: { id: string }[];
    };
    const ofGroup = { group_id: group.id };
    await sendAsOwner('createGroup', 201, { chat });
    const invite = await sendAsOwner('getInviteCode', 200, undefined, ofGroup);
    issuedCodes.inviteCode = (invite as { code: string }).code;
    const join = {
      invite_code: issuedCode('inviteCode'),
      first_name: LISTED_VALUES.otherFirstName,
      last_initial: 'N',
    };
    const joined = (await sendAsJoiner('joinGroup', 201, join)) as { member: { id: string } };
    const dad = await sendAsJoiner('addPlaceholderMember', 201, placeholder, ofGroup);
    const issued = await sendAsOwner('createChatLinkCode', 201, undefined, ofGroup);
    issuedCodes.linkCode = (issued as { code: string }).code;
    const link = {
      link_code: issuedCode('linkCode'),
      chat_id: LISTED_VALUES.otherChatId,
      title: LISTED_VALUES.otherChatTitle,
    };
    await sendAsJoiner('linkChat', 201, link);
    await sendAsOwner('getChat', 200, undefined, { chat_id: LISTED_VALUES.otherChatId });
    const pulled = await sendAsOwner('leaseNotifications', 200);
    expect(pulled).toMatchObject([{ type: 'member_joined' }, { type: 'chat_linked' }]);

    const tooLong = { name: LISTED_VALUES.groupName.repeat(6) };
    const refusals = [
      await sendAsJoiner('createUser', 409, signUp),
      await sendAsOwner('createGroup', 422, tooLong),
      await sendAsOwner('createGroup', 409, { chat }),
      await sendAsJoiner('joinGroup', 409, join),
      await sendAsJoiner('addPlaceholderMember', 409, placeholder, ofGroup),
      await sendAsOwner('createChatLinkCode', 409, undefined, ofGroup),
      await sendAsJoiner('linkChat', 409, link),
      await sendAsOwner('getChat', 404, undefined, { chat_id: LISTED_VALUES.unlinkedChatId }),
      await sendAsJoiner('unlinkChat', 403, undefined, { chat_id: LISTED_VALUES.chatId }),
    ];
    expect(refusals).toMatchObject([
      { code: 'already_registered' },
      { code: 'validation_failed', errors: [{ code: 'name_invalid' }] },
      { code: 'chat_already_linked' },
      { code: 'already_member' },
      { code: 'name_taken' },
      { code: 'group_already_linked' },
      { code: 'link_code_used' },
      { code: 'chat_not_linked' },
      { code: 'not_permitted' },
    ]);
    await sendAsJoiner('unlinkChat', 204, undefined, { chat_id: LISTED_VALUES.otherChatId });
    return {
      groupId: group.id,
      owner: group.members[0]?.id,
      joiner: joined.member.id,
      placeholder: (dad as { id: string }).id,
    };
  }

  /**
   * In this Group, the owner records two Expenses that all three share, one that they paid and one
   * that the joiner paid, and a Loan to the joiner. The joiner records a Settlement. Both read a
   * Transaction and the balances. The joiner edits the first Expense and the Loan, and the owner
   * deletes that Expense. So a pull has all four types of Notification about Transactions. Each of
   * these writes is refused too.
   */
  async function shareMoney({
    groupId,
    owner,
    joiner,
    placeholder,
  }: Awaited<ReturnType<typeof shareGroups>>) {
    const sendAsOwner = sendAs(OWNER);
    const sendAsJoiner = sendAs(JOINER);
    const { groups } = (await sendAsOwner('getDirectory', 200)) as {
      groups: { id: string; categories: { id: string; name: string }[] }[];
    };
    const categoryId = (name: string) =>
      groups.find(({ id }) => id === groupId)?.categories.find((one) => one.name === name)?.id;
    const inGroup = { group_id: groupId, origin_chat_id: LISTED_VALUES.otherChatId };

    const expense = {
      ...inGroup,
      kind: 'expense',
      amount: LISTED_VALUES.sharedExpenseAmount,
      category_id: categoryId(LISTED_VALUES.sharedCategoryName),
      payer_member_id: owner,
      split: {
        kind: 'exact',
        shares: [
          { member_id: owner, amount: LISTED_VALUES.ownShare },
          { member_id: joiner, amount: LISTED_VALUES.otherShare },
          { member_id: placeholder, amount: LISTED_VALUES.placeholderShare },
        ],
      },
      merchant: LISTED_VALUES.merchant,
      note: LISTED_VALUES.note,
    };
    const joinerPaid = { ...expense, payer_member_id: joiner };
    const loan = {
      ...inGroup,
      kind: 'loan',
      amount: LISTED_VALUES.loanAmount,
      lender_member_id: owner,
      borrower_member_id: joiner,
      note: LISTED_VALUES.loanNote,
    };
    const settlement = {
      ...inGroup,
      kind: 'settlement',
      amount: LISTED_VALUES.settlementAmount,
      payer_member_id: joiner,
      payee_member_id: owner,
      balance: 'shared',
      note: LISTED_VALUES.settlementNote,
    };
    const recorded = (await sendAsOwner('createTransaction', 201, expense)) as { id: string };
    await sendAsOwner('createTransaction', 201, joinerPaid);
    const lent = (await sendAsOwner('createTransaction', 201, loan)) as { id: string };
    await sendAsJoiner('createTransaction', 201, settlement);
    const ofExpense = { transaction_id: recorded.id };
    const ofLoan = { transaction_id: lent.id };

    await sendAsJoiner('getTransaction', 200, undefined, ofExpense);
    const balances = [
      await sendAsOwner('getGroupBalances', 200, undefined, { group_id: groupId }),
      await sendAsJoiner('getMyBalances', 200),
    ];
    for (const read of balances) {
      const shown = leaksIn([JSON.stringify(read)]);
      expect(shown).toEqual(expect.arrayContaining(['sharedBalance', 'loanAmount']));
    }

    const editedExpense = {
      ...expense,
      amount: LISTED_VALUES.editedExpenseAmount,
      category_id: categoryId(LISTED_VALUES.editedCategoryName),
      split: {
        kind: 'exact',
        shares: [
          { member_id: owner, amount: LISTED_VALUES.editedOwnShare },
          { member_id: joiner, amount: LISTED_VALUES.editedOtherShare },
          { member_id: placeholder, amount: LISTED_VALUES.editedPlaceholderShare },
        ],
      },
      merchant: LISTED_VALUES.editedMerchant,
      note: LISTED_VALUES.editedNote,
    };
    const editedLoan = {
      ...loan,
      amount: LISTED_VALUES.editedLoanAmount,
      note: LISTED_VALUES.editedLoanNote,
    };
    await sendAsJoiner('replaceTransaction', 200, editedExpense, ofExpense, 1);
    await sendAsJoiner('replaceTransaction', 200, editedLoan, ofLoan, 1);
    // A deleted Transaction is refused as deleted, so an old revision is refused before that.
    const staleRefusals = [
      await sendAsJoiner('replaceTransaction', 412, editedExpense, ofExpense, 1),
      await sendAsJoiner('replaceTransaction', 412, editedLoan, ofLoan, 1),
      await sendAsOwner('deleteTransaction', 412, undefined, ofExpense, 1),
    ];
    for (const refusal of staleRefusals) {
      expect(refusal).toMatchObject({ code: 'revision_conflict' });
    }
    await sendAsOwner('deleteTransaction', 204, undefined, ofExpense, 2);

    const pulled = (await sendAsOwner('leaseNotifications', 200)) as { type: string }[];
    expect(pulled.map(({ type }) => type).sort()).toEqual([
      // Of the Group flow, which unlinked a chat at the end.
      'chat_unlinked',
      'transaction_deleted',
      'transaction_edited',
      'transaction_edited',
      'transaction_recorded',
      // The Expense that the joiner paid, the Loan to them, and their Settlement to the owner.
      'untracked_money_added',
      'untracked_money_added',
      'untracked_money_added',
    ]);

    const wrongSum = { amount: LISTED_VALUES.editedExpenseAmount };
    const refusals = [
      await sendAsOwner('createTransaction', 422, { ...expense, ...wrongSum }),
      await sendAsOwner('createTransaction', 422, { ...joinerPaid, ...wrongSum }),
      await sendAsOwner('createTransaction', 422, { ...loan, borrower_member_id: owner }),
      await sendAsOwner('createTransaction', 403, { ...settlement, payee_member_id: placeholder }),
      await sendAsJoiner('replaceTransaction', 409, editedExpense, ofExpense, 2),
      await sendAsOwner('deleteTransaction', 409, undefined, ofExpense, 2),
    ];
    expect(refusals).toMatchObject([
      { code: 'validation_failed', errors: [{ code: 'split_does_not_add_up' }] },
      { code: 'validation_failed', errors: [{ code: 'split_does_not_add_up' }] },
      { code: 'validation_failed', errors: [{ code: 'same_member' }] },
      { code: 'not_permitted' },
      { code: 'transaction_deleted' },
      { code: 'transaction_deleted' },
    ]);
  }

  it('are JSON lines', () => {
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(() => JSON.parse(line) as unknown, line).not.toThrow();
    }
  });

  it('log each request by method, route, and status', () => {
    const requests = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.context === 'HttpRequest')
      .map(({ method, route, status }) => [method, route, status]);

    expect(requests).toEqual([
      ['GET', '/health', 200],
      ['POST', '/v1/users', 201],
      ['POST', '/v1/me/accounts', 201],
      ['POST', '/v1/me/accounts', 201],
      ['PUT', '/v1/me/time-zone', 204],
      ['GET', '/v1/me/directory', 200],
      ['POST', '/v1/transactions', 201],
      ['POST', '/v1/transactions', 201],
      ['POST', '/v1/transactions', 201],
      ['GET', '/v1/transactions/:transaction_id', 200],
      // The Group flow.
      ['POST', '/v1/users', 201],
      ['POST', '/v1/groups', 201],
      ['POST', '/v1/groups', 201],
      ['GET', '/v1/groups/:group_id/invite-code', 200],
      ['POST', '/v1/memberships', 201],
      ['POST', '/v1/groups/:group_id/members', 201],
      ['POST', '/v1/groups/:group_id/chat-link-codes', 201],
      ['POST', '/v1/chats', 201],
      ['GET', '/v1/chats/:chat_id', 200],
      ['GET', '/v1/notifications', 200],
      // What it refuses.
      ['POST', '/v1/users', 409],
      ['POST', '/v1/groups', 422],
      ['POST', '/v1/groups', 409],
      ['POST', '/v1/memberships', 409],
      ['POST', '/v1/groups/:group_id/members', 409],
      ['POST', '/v1/groups/:group_id/chat-link-codes', 409],
      ['POST', '/v1/chats', 409],
      ['GET', '/v1/chats/:chat_id', 404],
      ['DELETE', '/v1/chats/:chat_id', 403],
      ['DELETE', '/v1/chats/:chat_id', 204],
      // The shared money flow.
      ['GET', '/v1/me/directory', 200],
      ['POST', '/v1/transactions', 201],
      ['POST', '/v1/transactions', 201],
      ['POST', '/v1/transactions', 201],
      ['POST', '/v1/transactions', 201],
      ['GET', '/v1/transactions/:transaction_id', 200],
      ['GET', '/v1/groups/:group_id/balances', 200],
      ['GET', '/v1/me/balances', 200],
      ['PUT', '/v1/transactions/:transaction_id', 200],
      ['PUT', '/v1/transactions/:transaction_id', 200],
      ['PUT', '/v1/transactions/:transaction_id', 412],
      ['PUT', '/v1/transactions/:transaction_id', 412],
      ['DELETE', '/v1/transactions/:transaction_id', 412],
      ['DELETE', '/v1/transactions/:transaction_id', 204],
      ['GET', '/v1/notifications', 200],
      // What it refuses.
      ['POST', '/v1/transactions', 422],
      ['POST', '/v1/transactions', 422],
      ['POST', '/v1/transactions', 422],
      ['POST', '/v1/transactions', 403],
      ['PUT', '/v1/transactions/:transaction_id', 409],
      ['DELETE', '/v1/transactions/:transaction_id', 409],
    ]);
  });

  it('never hold a listed value through the recording, Group, and shared money flows', () => {
    expect(leaksIn(lines)).toEqual([]);
  });

  it('come from flows that send or get every listed value', () => {
    expect(leaksIn(traffic)).toEqual([...Object.keys(LISTED_VALUES), ...CODE_NAMES]);
  });

  it('never carry a URL', () => {
    expect(urlsIn(lines)).toEqual([]);
  });

  it.each([
    {
      what: 'a path that no route matches',
      path: `/v1/chats/${LISTED_VALUES.chatId}/nothing`,
      status: 404,
    },
    {
      what: 'a path that is badly encoded',
      path: `/v1/chats/${LISTED_VALUES.chatId}%zz`,
      status: 400,
    },
    {
      what: 'a body that is not JSON',
      path: '/v1/groups',
      body: LISTED_VALUES.groupName,
      status: 400,
    },
  ])('hold no listed value and no URL for $what', async ({ path, body, status }) => {
    const flowLines = lines.length;

    // Not through `callOperation`: the contract has no request like these.
    const pending = request(app.getHttpServer())
      .post(path)
      .set({ Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`, 'Content-Type': 'application/json' });
    const response = await pending.send(body);

    // Taken out again, so the other tests see only the lines of the flows.
    const written = lines.splice(flowLines);
    expect(response.status).toBe(status);
    expect(written.length).toBeGreaterThan(0);
    expect(leaksIn(written)).toEqual([]);
    expect(urlsIn(written)).toEqual([]);
  });

  it('never carry a request or response body', () => {
    expect(bodiesIn(lines)).toEqual([]);
  });

  it('mask what a request body holds when code logs one as an object', () => {
    const flowLines = lines.length;

    new Logger('Recording').error('Could not record', {
      first_name: LISTED_VALUES.firstName,
      name: LISTED_VALUES.accountName,
      opening_balance: LISTED_VALUES.openingBalance,
      time_zone: LISTED_VALUES.timeZone,
      amount: LISTED_VALUES.expenseAmount,
      merchant: LISTED_VALUES.merchant,
      note: LISTED_VALUES.note,
      origin_chat_id: LISTED_VALUES.chatId,
    });

    const logged = lines.splice(flowLines);
    expect(logged).toHaveLength(1);
    expect(leaksIn(logged)).toEqual([]);
  });

  it('mask what the requests, responses, and headers of the Group flow hold', () => {
    const flowLines = lines.length;

    new Logger('Groups').error('Could not answer', {
      'idempotency-key': `tg:${LISTED_VALUES.chatId}:1`,
      invite_code: issuedCode('inviteCode'),
      first_name: LISTED_VALUES.otherFirstName,
      last_initial: LISTED_VALUES.otherFirstName,
      link_code: issuedCode('linkCode'),
      code: issuedCode('linkCode'),
      new_chat_id: LISTED_VALUES.otherChatId,
      chat: { chat_id: LISTED_VALUES.chatId, title: LISTED_VALUES.chatTitle },
      members: [{ name: LISTED_VALUES.placeholderName, username: LISTED_VALUES.otherUsername }],
      recipient: {
        external_id: LISTED_VALUES.otherTelegramId,
        external_chat_id: LISTED_VALUES.chatId,
      },
      data: { group: { name: LISTED_VALUES.groupName }, chat_title: LISTED_VALUES.otherChatTitle },
    });

    const logged = lines.splice(flowLines);
    expect(logged).toHaveLength(1);
    expect(leaksIn(logged)).toEqual([]);
  });

  it('mask what the responses of the shared money flow hold', () => {
    const flowLines = lines.length;
    const member = { id: '01890a5d-ac96-774b-bcce-b302099a8057', name: LISTED_VALUES.firstName };

    new Logger('Transactions').error('Could not answer', {
      lines: [{ debtor: member, creditor: member, amount: LISTED_VALUES.sharedBalance }],
      data: {
        previous: {
          amount: LISTED_VALUES.sharedExpenseAmount,
          category: { name: LISTED_VALUES.sharedCategoryName },
          payer: member,
          merchant: LISTED_VALUES.merchant,
          note: LISTED_VALUES.note,
          split: { shares: [{ member_id: member.id, amount: LISTED_VALUES.ownShare }] },
          shares: [{ member, amount: LISTED_VALUES.otherShare }],
          my_account: { name: LISTED_VALUES.accountName },
        },
        current: { lender: member, borrower: member, amount: LISTED_VALUES.editedLoanAmount },
        edited_by: member,
        my_share: LISTED_VALUES.editedOwnShare,
      },
    });

    const logged = lines.splice(flowLines);
    expect(logged).toHaveLength(1);
    expect(leaksIn(logged)).toEqual([]);
  });

  it('mask what an object of the backend holds when code logs one', () => {
    const flowLines = lines.length;

    new Logger('Groups').error('Could not save', {
      group: {
        inviteCode: issuedCode('inviteCode'),
        chatLinks: [{ chatId: LISTED_VALUES.chatId, title: LISTED_VALUES.chatTitle }],
      },
      linkCode: issuedCode('linkCode'),
      firstName: LISTED_VALUES.firstName,
      externalId: LISTED_VALUES.telegramId,
      openingBalance: LISTED_VALUES.openingBalance,
      timeZone: LISTED_VALUES.timeZone,
      idempotencyKey: `tg:${LISTED_VALUES.otherChatId}:1`,
    });

    const logged = lines.splice(flowLines);
    expect(logged).toHaveLength(1);
    expect(leaksIn(logged)).toEqual([]);
  });

  describe('for an unexpected error', () => {
    /** What the logger writes when adding an Account throws this error. */
    async function logged(error: () => Error) {
      const flowLines = lines.length;
      newError = error;
      // Not through `callOperation`: the contract has no 500 for this operation.
      const response = await request(app.getHttpServer())
        .post('/v1/me/accounts')
        .set({
          Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
          'Kitty-Actor': LISTED_VALUES.telegramId,
          'Idempotency-Key': 'tg:unexpected-error',
        })
        .send({ name: 'Savings', opening_balance: 0 });
      newError = undefined;
      expect(response.status).toBe(500);
      // Taken out again, so the other tests see only the lines of the flows.
      const written = lines.splice(flowLines);
      const entries = written.map((line) => JSON.parse(line) as Record<string, unknown>);
      return { written, entry: entries.find(({ context }) => context === 'ProblemFilter') };
    }

    it.each([
      { what: 'one line', message: `Could not record ${LISTED_VALUES.note}` },
      { what: 'several lines', message: `Could not record:\n${LISTED_VALUES.note}\n` },
      {
        what: 'lines that look like frames',
        message: `Could not record\n    at ${LISTED_VALUES.note} (note.ts:1:1)\n    at ${LISTED_VALUES.merchant}`,
      },
    ])('hold the frames of its stack and not its message of $what', async ({ message }) => {
      const { written, entry } = await logged(() => new Error(message));

      expect(leaksIn(written)).toEqual([]);
      expect(entry).toMatchObject({ message: 'An unexpected error', error: 'Error' });
      const [first, ...others] = String(entry?.stack).split('\n');
      expect(first).toMatch(/^ {4}at newError .*logging\.test\.ts/);
      expect(others.length).toBeGreaterThan(0);
      for (const frame of others) expect(frame).toMatch(/^ {4}at /);
    });

    it.each([
      { what: 'changed', message: 'Could not record the Transaction' },
      { what: 'was emptied', message: '' },
      { what: 'was cut to its first line', message: 'Could not record' },
    ])('hold no stack when its message $what after the stack was written', async ({ message }) => {
      const { written, entry } = await logged(() => {
        const error = new Error(`Could not record\n    at ${LISTED_VALUES.note} (note.ts:1:1)`);
        // Reading the stack writes it, with the message as it is now.
        expect(error.stack).toContain(LISTED_VALUES.note);
        error.message = message;
        return error;
      });

      expect(leaksIn(written)).toEqual([]);
      expect(entry).toMatchObject({ message: 'An unexpected error', error: 'Error' });
      expect(entry?.stack).toBeUndefined();
    });
  });

  it('never show the API key', () => {
    expect(lines.join('\n')).not.toContain(TEST_CHANNEL_API_KEY);
  });

  describe('would fail the tests of the flows', () => {
    /** The lines of an error with this message, taken out again, so other tests don't see them. */
    function logged(message: string): string[] {
      const flowLines = lines.length;
      new Logger('Recording').error(message);
      return lines.splice(flowLines);
    }

    const written = Object.entries(LISTED_VALUES).flatMap(([name, value]) =>
      waysToWrite(value).map((text) => ({ name, text })),
    );

    it.each(written)('with $name in a message as $text', ({ name, text }) => {
      expect(leaksIn(logged(`Could not record ${text} for the User`))).toEqual([name]);
    });

    // The backend makes the codes, so their values are known only once the flow has run.
    it.each(CODE_NAMES)('with the %s in a message', (name) => {
      expect(leaksIn(logged(`Could not use ${issuedCode(name)}`))).toEqual([name]);
    });

    it.each([
      `/v1/chats/${LISTED_VALUES.chatId}`,
      '/v1/groups/01890a5d-ac96-774b-bcce-b302099a8057/members',
      '/v1/me/directory?since=1',
      'http://backend/v1/groups',
    ])('with the URL %s in a message', (url) => {
      expect(urlsIn(logged(`Could not answer ${url} in time`))).toEqual([url]);
    });

    const ids = { group_id: '01890a5d-ac96-774b-bcce-b302099a8057' };

    it.each([
      { what: 'a body', message: JSON.stringify(ids) },
      { what: 'a body inside a longer message', message: `Sent ${JSON.stringify(ids)} again` },
      { what: 'a body on several lines', message: JSON.stringify(ids, null, 2) },
      { what: 'a body that is a list', message: `Sent ${JSON.stringify([ids.group_id])}` },
      { what: 'a body as Node prints it', message: inspect(ids) },
    ])('with $what as a string', ({ message }) => {
      expect(bodiesIn(logged(message))).toEqual([`message: ${JSON.stringify(message)}`]);
    });
  });
});
