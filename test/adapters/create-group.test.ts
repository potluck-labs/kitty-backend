import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { CreateGroup } from '../../src/groups/application/create-group.js';
import { GetGroup } from '../../src/groups/application/get-group.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  ACCOUNT_BALANCES,
  type AccountBalances,
} from '../../src/ledger/application/account-balances.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { NotFound } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlapWritingGroup } from '../support/overlap.js';

/** Making a Group with the real database adapters, logged in as `kitty_app`. */
describe('making a Group against Postgres', () => {
  let backend: Backend;
  let groups: GroupRepository;
  let nextChannelUserId = 9001;

  beforeAll(async () => {
    backend = await startBackend();
    groups = backend.get(GROUP_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  async function signUp(): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    return userId;
  }

  function createFromChat(userId: Id, chatId: string, title: string) {
    const chat = { chatId, title };
    return backend.get(CreateGroup).execute({ userId, channel: 'telegram', chat });
  }

  function create(userId: Id, name: string) {
    return backend.get(CreateGroup).execute({ userId, channel: 'telegram', name });
  }

  /** The use case with these in place of the backend's own. */
  function createGroupWith({
    groupRepository = groups,
    ledger = backend.get(LedgerFrontDesk),
  }: {
    groupRepository?: GroupRepository;
    ledger?: LedgerFrontDesk;
  }): CreateGroup {
    return new CreateGroup(
      groupRepository,
      backend.get(UsersFrontDesk),
      ledger,
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    );
  }

  it('stores the Group, which its maker then reads, until it ends', async () => {
    const ana = await signUp();

    const { nameFromFallback, ...trip } = await create(ana, 'Lisbon trip');

    const read = () =>
      backend.get(GetGroup).execute({ userId: ana, groupId: trip.id, channel: 'telegram' });
    expect(nameFromFallback).toBe(false);
    expect(await read()).toEqual(trip);
    await backend
      .get<Kysely<Database>>(DATABASE)
      .updateTable('groups')
      .set({ ended_at: new Date() })
      .where('id', '=', trip.id)
      .execute();
    await expect(read()).rejects.toThrow(NotFound);
  });

  it('links the chat, which keeps its whole title, until the Group ends', async () => {
    const ana = await signUp();
    const title = 'Flat 3B '.repeat(20);

    const flat = await createFromChat(ana, '-1001', title);

    const linked = () => groups.findByChat('telegram', '-1001');
    const chatLinks = [{ channel: 'telegram', chatId: '-1001', title }];
    expect(await linked()).toMatchObject({ id: flat.id, members: [{ userId: ana }], chatLinks });
    expect(await groups.listForUser(ana)).toMatchObject([
      { name: 'Personal', chatLinks: [] },
      { id: flat.id, chatLinks },
    ]);
    await backend
      .get<Kysely<Database>>(DATABASE)
      .updateTable('groups')
      .set({ ended_at: new Date() })
      .where('id', '=', flat.id)
      .execute();
    expect(await linked()).toBeUndefined();
  });

  it.each(['-1002', '-1002\u0000', '-1002\ud800'])('finds no Group for the chat %j', async (id) => {
    expect(await groups.findByChat('telegram', id)).toBeUndefined();
  });

  it('gives a chat one Group when two requests for it arrive at the same time', async () => {
    const ana = await signUp();
    const ben = await signUp();

    // Ben's request finds no link, and Ana's then commits hers before Ben's is saved.
    const chat = { chatId: '-1003', title: 'Trip' };
    const [refusal, flat] = await overlapWritingGroup(
      backend,
      (pausing) =>
        createGroupWith({ groupRepository: pausing })
          .execute({ userId: ben, channel: 'telegram', chat })
          .then(
            () => 'It was made.',
            (error: unknown) => error,
          ),
      () => createFromChat(ana, '-1003', 'Flat 3B'),
    );

    expect(refusal).toMatchObject({ code: 'chat_already_linked' });
    expect(await groups.findByChat('telegram', '-1003')).toMatchObject({ id: flat.id });
    expect(await groups.listForUser(ben)).toMatchObject([{ name: 'Personal' }]);
  });

  it('leaves no Group when saving its Categories fails', async () => {
    const ana = await signUp();
    const categories = backend.get<CategoryRepository>(CATEGORY_REPOSITORY);
    const failingCategories: CategoryRepository = {
      add: async (added) => {
        await categories.add(added);
        throw new Error('The step failed after writing its rows.');
      },
      listForGroup: (groupId) => categories.listForGroup(groupId),
      findById: (id) => categories.findById(id),
    };
    const ledger = new LedgerFrontDesk(
      failingCategories,
      backend.get<BookRepository>(BOOK_REPOSITORY),
      backend.get<AccountBalances>(ACCOUNT_BALANCES),
      systemClock,
      systemRandom,
    );

    const creating = createGroupWith({ ledger }).execute({
      userId: ana,
      channel: 'telegram',
      name: 'Lisbon trip',
    });

    await expect(creating).rejects.toThrow('The step failed after writing its rows.');
    expect(await groups.listForUser(ana)).toMatchObject([{ name: 'Personal' }]);
  });

  it('stops at 50 Groups when two requests from one User arrive at the same time', async () => {
    const ana = await signUp();
    // The Personal Group is the first, so this leaves room for one more.
    for (let number = 2; number <= 49; number++) await create(ana, `Group ${number}`);

    const [fiftieth, refusal] = await overlapWritingGroup(
      backend,
      (pausing) =>
        createGroupWith({ groupRepository: pausing }).execute({
          userId: ana,
          channel: 'telegram',
          name: 'Lisbon trip',
        }),
      () =>
        create(ana, 'One more').then(
          () => 'It was made.',
          (error: unknown) => error,
        ),
    );

    expect(fiftieth).toMatchObject({ name: 'Lisbon trip' });
    expect(refusal).toMatchObject({ code: 'limit_reached', limit: 'user_groups' });
    expect(await groups.listForUser(ana)).toHaveLength(50);
  });
});
