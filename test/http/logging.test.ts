import { Console } from 'node:console';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Random, systemRandom } from '../../src/shared/random.js';
import { callOperation } from '../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/**
 * What the Log rule and `createLogger` keep out of the logs, as the flow below sends it. No log
 * line has one of these by chance, so finding one means it leaked. Amounts are in cents, and longer
 * than a process id or a duration.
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
  incomeAmount: 7462918353,
  transferAmount: 3918274657,
};

/**
 * Every key a line of the flow may have, each with a plain value: the logger's own, and those of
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
  return Object.entries(LISTED_VALUES)
    .filter(([, value]) => log.includes(String(value).toLowerCase()))
    .map(([name]) => name);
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
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await app.close();
    await postgres.stop();
  });

  /** Signs up, makes two Accounts, sets a time zone, and records one Transaction of each kind. */
  async function recordEverything() {
    let nextKey = 1;
    const send = async (operationId: string, status: number, body?: object) => {
      const response = await callOperation(app, operationId, {
        headers: {
          Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
          'Kitty-Actor': LISTED_VALUES.telegramId,
          'Kitty-Actor-Username': LISTED_VALUES.username,
          ...(body && { 'Idempotency-Key': `tg:${LISTED_VALUES.telegramId}:${nextKey++}` }),
        },
        ...(body && { body }),
      });
      expect(response.status, operationId).toBe(status);
      return response.body as unknown;
    };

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
    await send('createTransaction', 201, {
      kind: 'transfer',
      amount: LISTED_VALUES.transferAmount,
      from_account_id: account.id,
      to_account_id: otherAccount.id,
    });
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
      .filter((entry) => entry.context === 'HttpRequest');

    expect(requests).toEqual([
      expect.objectContaining({ method: 'GET', route: '/health', status: 200 }),
      expect.objectContaining({ method: 'POST', route: '/v1/users', status: 201 }),
      expect.objectContaining({ method: 'POST', route: '/v1/me/accounts', status: 201 }),
      expect.objectContaining({ method: 'POST', route: '/v1/me/accounts', status: 201 }),
      expect.objectContaining({ method: 'PUT', route: '/v1/me/time-zone', status: 204 }),
      expect.objectContaining({ method: 'GET', route: '/v1/me/directory', status: 200 }),
      expect.objectContaining({ method: 'POST', route: '/v1/transactions', status: 201 }),
      expect.objectContaining({ method: 'POST', route: '/v1/transactions', status: 201 }),
      expect.objectContaining({ method: 'POST', route: '/v1/transactions', status: 201 }),
    ]);
  });

  it('never hold a listed value through a whole recording flow', () => {
    expect(leaksIn(lines)).toEqual([]);
  });

  it('never carry a request or response body', () => {
    for (const line of lines) {
      const fields = Object.entries(JSON.parse(line) as Record<string, unknown>);

      const unexpected = fields.filter(
        ([key, value]) => !LINE_KEYS.includes(key) || (typeof value === 'object' && value !== null),
      );

      expect(unexpected, line).toEqual([]);
    }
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
      // Taken out again, so the other tests see only the lines of the flow.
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

    it('hold no stack when its message changed after the stack was written', async () => {
      const { written, entry } = await logged(() => {
        const error = new Error(`Could not record\n    at ${LISTED_VALUES.note}`);
        // Reading the stack writes it, with the message as it is now.
        expect(error.stack).toContain(LISTED_VALUES.note);
        error.message = 'Could not record the Transaction';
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

  describe('would fail the test of the flow', () => {
    const written = Object.entries(LISTED_VALUES).flatMap(([name, value]) =>
      waysToWrite(value).map((text) => ({ name, text })),
    );

    it.each(written)('with $name in a message as $text', ({ name, text }) => {
      const flowLines = lines.length;

      new Logger('Recording').error(`Could not record ${text} for the User`);

      // Taken out again, so the other tests see only the lines of the flow.
      expect(leaksIn(lines.splice(flowLines))).toEqual([name]);
    });
  });
});
