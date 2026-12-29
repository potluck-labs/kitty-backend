import type { GroupRepository } from '../../src/groups/application/group-repository.js';
import type { LinkCodeRepository } from '../../src/groups/application/link-code-repository.js';
import { ChatAlreadyLinked, chatLinkIn, type Group } from '../../src/groups/domain/group.js';
import type { LinkCode } from '../../src/groups/domain/link-code.js';
import type {
  AccountBalances,
  AccountSums,
} from '../../src/ledger/application/account-balances.js';
import type { BookRepository } from '../../src/ledger/application/book-repository.js';
import type { CategoryRepository } from '../../src/ledger/application/category-repository.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import type { TransactionRepository } from '../../src/ledger/application/transaction-repository.js';
import type { AccountOpening } from '../../src/ledger/domain/account-opening.js';
import {
  type BalanceKind,
  type BalanceLedgerAccount,
  type Book,
  type CategoryLedgerAccount,
  isBalanceKind,
  type UntrackedMoneyLedgerAccount,
} from '../../src/ledger/domain/book.js';
import type { Category } from '../../src/ledger/domain/category.js';
import type { Posting } from '../../src/ledger/domain/posting.js';
import type { RecordedTransaction } from '../../src/ledger/domain/recorded-transaction.js';
import type { Revision, Transaction } from '../../src/ledger/domain/transaction.js';
import type {
  AckBatch,
  ChatMove,
  LeaseRequest,
  NotificationOutbox,
  RenewalRequest,
} from '../../src/notifications/application/notification-outbox.js';
import type { AckResult, Notification } from '../../src/notifications/domain/notification.js';
import { type Channel, isSameChannel } from '../../src/shared/channel.js';
import type { Clock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import type { Random } from '../../src/shared/random.js';
import type { UnitOfWork } from '../../src/shared/unit-of-work.js';
import type { UserRepository } from '../../src/users/application/user-repository.js';
import {
  type Account,
  AlreadyRegistered,
  type ChannelIdentity,
  type User,
} from '../../src/users/domain/user.js';

// In-memory fakes for use-case tests (ADR 0007). Each behaves as its database adapter does.

export function fixedClock(now: Date): Clock {
  return { now: () => new Date(now) };
}

/** Random bytes from a counter, so every call gives different bytes and a run repeats. */
export function countingRandom(): Random {
  let counter = 0;
  return {
    bytes: (length) => {
      counter++;
      const bytes = new Uint8Array(length);
      for (let index = 0; index < length; index++) bytes[index] = (counter >> (8 * index)) & 0xff;
      return bytes;
    },
  };
}

/** Sorts as `order by id` does. */
function byId(a: { readonly id: Id }, b: { readonly id: Id }): number {
  return a.id < b.id ? -1 : 1;
}

/** Runs the work as it is. The adapter tests check that a database transaction undoes it. */
export const passThroughUnitOfWork: UnitOfWork = {
  allOrNothing: (work) => work(),
};

export class InMemoryUsers implements UserRepository {
  private readonly users = new Map<Id, User>();
  private readonly deletedAccounts = new Set<Id>();
  private readonly placeholderUntrackedMoney = new Map<Id, Account>();
  private readonly usernamesAsLoaded = new WeakMap<ChannelIdentity, string | null>();

  add(user: User): Promise<void> {
    for (const identity of user.channelIdentities) {
      if (this.find(identity.channel, identity.channelUserId) !== undefined) {
        return Promise.reject(new AlreadyRegistered());
      }
    }
    this.store(user);
    return Promise.resolve();
  }

  save(user: User): Promise<void> {
    const stored = this.users.get(user.id);
    if (stored === undefined) return Promise.reject(new Error('The User was never added.'));
    // Like the adapter, a username that did not change since `findById` is not written again.
    const channelIdentities = user.channelIdentities.map((identity) =>
      this.usernamesAsLoaded.get(identity) === identity.username
        ? (stored.channelIdentities.find((candidate) => candidate.id === identity.id) ?? identity)
        : identity,
    );
    // A record that is already there stays as it is.
    const newAcceptances = user.noticeAcceptances.filter(
      ({ version }) =>
        !stored.noticeAcceptances.some((acceptance) => acceptance.version === version),
    );
    for (const { id } of user.newlyDeletedAccounts) this.deleteAccount(id);
    // An Account that is already there keeps its opening time. One that is missing from `user`
    // stays too, because only `newlyDeletedAccounts` says which ones are deleted.
    const oldAccounts = stored.accounts.map((account) => {
      const saved = user.accounts.find(({ id }) => id === account.id);
      return saved === undefined ? account : { ...saved, openedAt: account.openedAt };
    });
    const newAccounts = user.accounts.filter(
      ({ id }) => !stored.accounts.some((account) => account.id === id),
    );
    this.store({
      ...user,
      channelIdentities,
      noticeAcceptances: [...stored.noticeAcceptances, ...newAcceptances],
      accounts: [...oldAccounts, ...newAccounts],
      newlyDeletedAccounts: [],
    });
    return Promise.resolve();
  }

  /** Stores the User, and moves each of their usernames off every other Channel identity. */
  private store(user: User): void {
    for (const identity of user.channelIdentities) {
      if (identity.username === null) continue;
      const taken = `${identity.channel}:${identity.username.toLowerCase()}`;
      for (const other of this.users.values()) {
        const released = other.channelIdentities.map((candidate) =>
          candidate.id !== identity.id &&
          candidate.username !== null &&
          `${candidate.channel}:${candidate.username.toLowerCase()}` === taken
            ? { ...candidate, username: null }
            : candidate,
        );
        this.users.set(other.id, { ...other, channelIdentities: released });
      }
    }
    this.users.set(user.id, structuredClone(user));
  }

  findById(id: Id): Promise<User | undefined> {
    const user = this.users.get(id);
    if (user === undefined) return Promise.resolve(undefined);
    const loaded = {
      ...structuredClone(user),
      accounts: structuredClone(user.accounts)
        .filter((account) => !this.deletedAccounts.has(account.id))
        .sort(byId),
    };
    for (const identity of loaded.channelIdentities) {
      this.usernamesAsLoaded.set(identity, identity.username);
    }
    return Promise.resolve(loaded);
  }

  /** Holds nothing, because use-case tests run one request at a time. */
  lockById(id: Id): Promise<User | undefined> {
    return this.findById(id);
  }

  idOfChannelIdentity(channel: Channel, channelUserId: string): Promise<Id | undefined> {
    return Promise.resolve(this.find(channel, channelUserId)?.id);
  }

  usernamesOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>> {
    const usernames = new Map<Id, string>();
    for (const { id, channelIdentities } of this.users.values()) {
      if (!userIds.includes(id)) continue;
      for (const identity of channelIdentities) {
        if (isSameChannel(identity.channel, channel) && identity.username !== null) {
          usernames.set(id, identity.username);
        }
      }
    }
    return Promise.resolve(usernames);
  }

  channelUserIdsOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>> {
    return Promise.resolve(
      new Map(
        [...this.users.values()]
          .filter(({ id }) => userIds.includes(id))
          .flatMap(({ id, channelIdentities }) =>
            channelIdentities
              .filter((identity) => isSameChannel(identity.channel, channel))
              .map((identity) => [id, identity.channelUserId]),
          ),
      ),
    );
  }

  addPlaceholderUntrackedMoney(memberId: Id, untrackedMoney: Account): Promise<void> {
    // What the unique constraint refuses.
    if (this.placeholderUntrackedMoney.has(memberId)) {
      return Promise.reject(new Error('The Placeholder Member has its Untracked money already.'));
    }
    this.placeholderUntrackedMoney.set(memberId, untrackedMoney);
    return Promise.resolve();
  }

  /** The Untracked money of this Placeholder Member, which no use case reads yet. */
  untrackedMoneyOfPlaceholder(memberId: Id): Account | undefined {
    return this.placeholderUntrackedMoney.get(memberId);
  }

  /** Marks an Account as deleted, as `deleted_at` does in its row. */
  deleteAccount(id: Id): void {
    this.deletedAccounts.add(id);
  }

  /** Every User, so a test can check how many there are. */
  all(): User[] {
    return [...this.users.values()];
  }

  private find(channel: Channel, channelUserId: string): User | undefined {
    const wanted = `${channel}:${channelUserId}`;
    return [...this.users.values()].find((user) =>
      user.channelIdentities.some(
        (identity) => `${identity.channel}:${identity.channelUserId}` === wanted,
      ),
    );
  }
}

export class InMemoryGroups implements GroupRepository {
  /** @param linkCodes Where `lockByLinkCode` looks, for a test that links a chat. */
  constructor(private readonly linkCodes = new InMemoryLinkCodes()) {}

  private readonly groups = new Map<Id, Group>();
  private readonly ended = new Set<Id>();

  add(group: Group): Promise<void> {
    if (this.hasTakenChat(group)) return Promise.reject(new ChatAlreadyLinked());
    this.groups.set(group.id, structuredClone(group));
    return Promise.resolve();
  }

  save(group: Group): Promise<void> {
    const stored = this.groups.get(group.id);
    if (stored === undefined) return Promise.reject(new Error('No Group has this id.'));
    // Only a new chat gets the refusal. The unique constraint on a chat's new id is a plain error.
    const moved = group.chatLinks.filter((link) => chatLinkIn(stored, link.channel));
    if (this.hasTakenChat({ ...group, chatLinks: moved })) {
      return Promise.reject(new Error("The chat's new id is linked to another Group."));
    }
    if (this.hasTakenChat(group)) return Promise.reject(new ChatAlreadyLinked());
    // Only the name, new Members, the names of Members, and the chats are written, as the adapter
    // does. A chat that stays keeps its title.
    const newMembers = group.members.filter(
      (member) => !stored.members.some(({ id }) => id === member.id),
    );
    const oldMembers = stored.members.map((member) => {
      const { name, nameKey } = group.members.find(({ id }) => id === member.id) ?? member;
      return { ...member, name, nameKey };
    });
    const members = [...oldMembers, ...structuredClone(newMembers)];
    const newLinks = group.chatLinks.filter((link) => !chatLinkIn(stored, link.channel));
    const keptLinks = stored.chatLinks.flatMap((link) => {
      const kept = chatLinkIn(group, link.channel);
      return kept === undefined ? [] : [{ ...link, chatId: kept.chatId }];
    });
    const chatLinks = [...keptLinks, ...structuredClone(newLinks)];
    this.groups.set(group.id, { ...stored, name: group.name, members, chatLinks });
    return Promise.resolve();
  }

  findById(id: Id): Promise<Group | undefined> {
    const group = this.groups.get(id);
    return Promise.resolve(
      group === undefined || this.ended.has(id) ? undefined : this.loaded(group),
    );
  }

  lockById(id: Id): Promise<Group | undefined> {
    // Nothing else runs here meanwhile, so there is no lock to take.
    return this.findById(id);
  }

  lockByInviteCode(code: string): Promise<Group | undefined> {
    // Nothing else runs here meanwhile, so there is no lock to take.
    const group = [...this.groups.values()].find(({ inviteCode }) => inviteCode === code);
    return group === undefined ? Promise.resolve(undefined) : this.findById(group.id);
  }

  lockByLinkCode(code: string): Promise<Group | undefined> {
    // Nothing else runs here meanwhile, so there is no lock to take.
    const groupId = this.linkCodes.groupIdOf(code);
    return groupId === undefined ? Promise.resolve(undefined) : this.findById(groupId);
  }

  lockByChat(channel: Channel, chatId: string): Promise<Group | undefined> {
    // Nothing else runs here meanwhile, so there is no lock to take.
    return this.findByChat(channel, chatId);
  }

  async findByChat(channel: Channel, chatId: string): Promise<Group | undefined> {
    const [group] = this.linkedTo(channel, chatId);
    return group === undefined ? undefined : this.findById(group.id);
  }

  /** What the unique constraint refuses. It also sees the link of an ended Group. */
  private hasTakenChat(group: Group): boolean {
    return group.chatLinks.some(({ channel, chatId }) =>
      this.linkedTo(channel, chatId).some(({ id }) => id !== group.id),
    );
  }

  /** The Groups linked to this chat, an ended one too. The database allows only one. */
  private linkedTo(channel: string, chatId: string): Group[] {
    return [...this.groups.values()].filter((group) =>
      group.chatLinks.some((link) => link.channel === channel && link.chatId === chatId),
    );
  }

  listForUser(userId: Id): Promise<Group[]> {
    // A `Group` here has only current Members, so there are no Former Members to leave out.
    return Promise.resolve(
      [...this.groups.values()]
        .filter((group) => !this.ended.has(group.id))
        .filter((group) => group.members.some((member) => member.userId === userId))
        .map((group) => this.loaded(group))
        .sort(byId),
    );
  }

  /** Ends a Group, which no use case does yet. */
  end(id: Id): void {
    this.ended.add(id);
  }

  /** A copy with the Members in the order the adapter reads them. */
  private loaded(group: Group): Group {
    const copy = structuredClone(group);
    return { ...copy, members: copy.members.toSorted(byId) };
  }

  all(): Group[] {
    return [...this.groups.values()];
  }
}

export class InMemoryLinkCodes implements LinkCodeRepository {
  private readonly linkCodes = new Map<string, LinkCode>();
  private readonly cancelled = new Set<string>();

  add(linkCode: LinkCode): Promise<void> {
    for (const { code, groupId, usedAt } of this.linkCodes.values()) {
      if (groupId === linkCode.groupId && usedAt === null) this.cancelled.add(code);
    }
    this.linkCodes.set(linkCode.code, structuredClone(linkCode));
    return Promise.resolve();
  }

  find(code: string): Promise<LinkCode | undefined> {
    return Promise.resolve(
      this.cancelled.has(code) ? undefined : structuredClone(this.linkCodes.get(code)),
    );
  }

  /** The Group of this code, also of a cancelled one, as `lockByLinkCode` finds it. */
  groupIdOf(code: string): Id | undefined {
    return this.linkCodes.get(code)?.groupId;
  }

  save({ code, usedAt }: LinkCode): Promise<void> {
    const stored = this.linkCodes.get(code);
    if (stored === undefined) return Promise.reject(new Error('No Link code has this text.'));
    this.linkCodes.set(code, { ...stored, usedAt });
    return Promise.resolve();
  }
}

export class InMemoryOutbox implements NotificationOutbox {
  private notifications: Notification[] = [];
  private readonly leasedUntil = new Map<Id, Date>();
  private readonly acks = new Map<Id, { result: AckResult; ackedAt: Date }>();

  add(notifications: readonly Notification[]): Promise<void> {
    this.notifications.push(...structuredClone(notifications));
    return Promise.resolve();
  }

  lease({ channel, limit, now, leasedUntil }: LeaseRequest): Promise<Notification[]> {
    const leased = this.notifications
      .filter((notification) => isSameChannel(notification.channel, channel))
      .filter(({ id }) => !this.acks.has(id))
      .filter(({ id }) => (this.leasedUntil.get(id) ?? now) <= now)
      .sort(byId)
      .slice(0, limit);
    for (const { id } of leased) this.leasedUntil.set(id, leasedUntil);
    return Promise.resolve(structuredClone(leased));
  }

  renew({ channel, ids, now, leasedUntil }: RenewalRequest): Promise<ReadonlySet<Id>> {
    const renewed = this.notifications
      .filter((notification) => isSameChannel(notification.channel, channel))
      .filter(({ id }) => ids.includes(id) && !this.acks.has(id))
      .filter(({ id }) => {
        const until = this.leasedUntil.get(id);
        return until !== undefined && until > now && until <= leasedUntil;
      })
      .map(({ id }) => id);
    for (const id of renewed) this.leasedUntil.set(id, leasedUntil);
    return Promise.resolve(new Set(renewed));
  }

  ack({ channel, results, now }: AckBatch): Promise<void> {
    for (const notification of this.notifications) {
      const result = results.get(notification.id);
      if (result === undefined || !isSameChannel(notification.channel, channel)) continue;
      if (!this.acks.has(notification.id)) this.acks.set(notification.id, { result, ackedAt: now });
    }
    return Promise.resolve();
  }

  moveToNewChatId({ channel, oldChatId, newChatId }: ChatMove): Promise<void> {
    this.notifications = this.notifications.map((notification) => {
      const { id, recipient } = notification;
      const moves =
        isSameChannel(notification.channel, channel) &&
        !this.acks.has(id) &&
        recipient.kind === 'group' &&
        recipient.externalChatId === oldChatId;
      return moves
        ? { ...notification, recipient: { ...recipient, externalChatId: newChatId } }
        : notification;
    });
    return Promise.resolve();
  }

  deleteAckedUntil(time: Date): Promise<void> {
    this.notifications = this.notifications.filter(({ id }) => {
      const ack = this.acks.get(id);
      return ack === undefined || ack.ackedAt > time;
    });
    return Promise.resolve();
  }

  /** The ack that counts for the Notification, if there is one. */
  ackOf(id: Id): { result: AckResult; ackedAt: Date } | undefined {
    return this.acks.get(id);
  }

  /** Every Notification that isn't deleted, in the order they were written. */
  all(): Notification[] {
    return structuredClone(this.notifications);
  }
}

export class InMemoryCategories implements CategoryRepository {
  private readonly categories: Category[] = [];

  add(categories: readonly Category[]): Promise<void> {
    this.categories.push(...structuredClone(categories));
    return Promise.resolve();
  }

  listForGroup(groupId: Id): Promise<Category[]> {
    return Promise.resolve(
      structuredClone(this.categories)
        .filter((category) => category.groupId === groupId)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    );
  }

  findById(id: Id): Promise<Category | undefined> {
    return Promise.resolve(structuredClone(this.categories.find((category) => category.id === id)));
  }
}

/** A Ledger account, as a test names it. */
export interface DescribedLedgerAccount {
  /** The User or the Placeholder Member whose Book it is in. */
  readonly ownerId: Id;
  readonly kind: 'account' | 'category' | BalanceKind | 'opening_balance' | 'income' | 'correction';
  /** Its Account, its Category, or the other Member. `null` when a Book has only one of the kind. */
  readonly heldId: Id | null;
}

export class InMemoryBooks implements BookRepository {
  /** By the id of the User or the Placeholder Member they belong to. */
  private readonly books = new Map<Id, Book>();
  private readonly openings = new Map<Id, AccountOpening>();
  /** The Ledger account of each Account that has one, by Account id. */
  private readonly ledgerAccounts = new Map<Id, { readonly id: Id; readonly bookId: Id }>();
  private readonly categoryLedgerAccounts: CategoryLedgerAccount[] = [];
  private readonly balanceLedgerAccounts: BalanceLedgerAccount[] = [];

  addIfMissing(book: Book): Promise<Book> {
    const existing = this.books.get(book.owner.id);
    if (existing !== undefined) return Promise.resolve(structuredClone(existing));
    this.books.set(book.owner.id, structuredClone(book));
    return Promise.resolve(book);
  }

  addOpening(opening: AccountOpening): Promise<void> {
    this.openings.set(opening.id, structuredClone(opening));
    const { ledgerAccountId: id, bookId } = opening;
    this.ledgerAccounts.set(opening.accountId, { id, bookId });
    return Promise.resolve();
  }

  openingOf(accountId: Id): Promise<AccountOpening> {
    const opening = this.allOpenings().find((candidate) => candidate.accountId === accountId);
    if (opening === undefined) return Promise.reject(new Error('The Account has no opening.'));
    return Promise.resolve(structuredClone(opening));
  }

  addPostings(openingId: Id, postings: readonly Posting[]): Promise<void> {
    const opening = this.openings.get(openingId);
    if (opening === undefined) return Promise.reject(new Error('The opening was never added.'));
    const all = [...opening.postings, ...structuredClone(postings)];
    this.openings.set(openingId, { ...opening, postings: all });
    return Promise.resolve();
  }

  ledgerAccountOf(accountId: Id): Promise<Id> {
    const ledgerAccount = this.ledgerAccounts.get(accountId);
    if (ledgerAccount === undefined) {
      return Promise.reject(new Error('The Account has no Ledger account.'));
    }
    return Promise.resolve(ledgerAccount.id);
  }

  addUntrackedMoneyLedgerAccountIfMissing({
    id,
    bookId,
    accountId,
  }: UntrackedMoneyLedgerAccount): Promise<Id> {
    const existing = this.ledgerAccounts.get(accountId);
    if (existing !== undefined) return Promise.resolve(existing.id);
    this.ledgerAccounts.set(accountId, { id, bookId });
    return Promise.resolve(id);
  }

  addCategoryTotalLedgerAccountIfMissing(ledgerAccount: CategoryLedgerAccount): Promise<Id> {
    const existing = this.categoryLedgerAccounts.find(
      ({ bookId, categoryId }) =>
        bookId === ledgerAccount.bookId && categoryId === ledgerAccount.categoryId,
    );
    if (existing !== undefined) return Promise.resolve(existing.id);
    this.categoryLedgerAccounts.push({ ...ledgerAccount });
    return Promise.resolve(ledgerAccount.id);
  }

  addBalanceLedgerAccountIfMissing(ledgerAccount: BalanceLedgerAccount): Promise<Id> {
    const existing = this.balanceLedgerAccounts.find(
      ({ bookId, otherMemberId, balance }) =>
        bookId === ledgerAccount.bookId &&
        otherMemberId === ledgerAccount.otherMemberId &&
        balance === ledgerAccount.balance,
    );
    if (existing !== undefined) return Promise.resolve(existing.id);
    this.balanceLedgerAccounts.push({ ...ledgerAccount });
    return Promise.resolve(ledgerAccount.id);
  }

  /** The Book of a User or a Placeholder Member, so a test can check its Ledger accounts. */
  bookOf(ownerId: Id): Book | undefined {
    return this.books.get(ownerId);
  }

  /** The Ledger account of a User's Category total, so a test can check what is on it. */
  categoryTotalOf(userId: Id, categoryId: Id): Id | undefined {
    const bookId = this.books.get(userId)?.id;
    return this.categoryLedgerAccounts.find(
      (candidate) => candidate.bookId === bookId && candidate.categoryId === categoryId,
    )?.id;
  }

  /** Whose Book a Ledger account is in, and what it holds. */
  describe(ledgerAccountId: Id): DescribedLedgerAccount {
    const named = [
      ...[...this.ledgerAccounts].map(([accountId, { id, bookId }]) => ({
        id,
        bookId,
        kind: 'account' as const,
        heldId: accountId,
      })),
      ...this.categoryLedgerAccounts.map(({ id, bookId, categoryId }) => ({
        id,
        bookId,
        kind: 'category' as const,
        heldId: categoryId,
      })),
      ...this.balanceLedgerAccounts.map(({ id, bookId, balance, otherMemberId }) => ({
        id,
        bookId,
        kind: balance,
        heldId: otherMemberId,
      })),
      ...[...this.books.values()].flatMap((book) =>
        (
          [
            ['opening_balance', book.openingBalanceLedgerAccountId],
            ['income', book.incomeLedgerAccountId],
            ['correction', book.correctionLedgerAccountId],
          ] as const
        ).map(([kind, id]) => ({ id, bookId: book.id, kind, heldId: null })),
      ),
    ].filter(({ id }) => id === ledgerAccountId);
    const [found, ...others] = named;
    const book = [...this.books.values()].find(({ id }) => id === found?.bookId);
    if (found === undefined || others.length > 0 || book === undefined) {
      throw new Error('Not exactly one Ledger account in a Book has this id.');
    }
    return { ownerId: book.owner.id, kind: found.kind, heldId: found.heldId };
  }

  /** Every Account's opening, the oldest first. */
  allOpenings(): AccountOpening[] {
    return [...this.openings.values()];
  }

  /** The Ledger account of each Account that has one, by Account id. */
  allLedgerAccounts(): Map<Id, Id> {
    return new Map([...this.ledgerAccounts].map(([accountId, { id }]) => [accountId, id]));
  }
}

/** A Transaction with all its revisions, the first one first, and a delete's own last. */
interface StoredTransaction {
  readonly facts: Omit<Transaction, 'revision'>;
  readonly revisions: Revision[];
  deletedAt: Date | null;
}

export class InMemoryTransactions implements TransactionRepository {
  /** @param books Where `findById` looks up whose Book each Posting is in. */
  constructor(private readonly books = new InMemoryBooks()) {}

  private readonly transactions: StoredTransaction[] = [];

  add({ revision, ...facts }: Transaction): Promise<void> {
    this.transactions.push(structuredClone({ facts, revisions: [revision], deletedAt: null }));
    return Promise.resolve();
  }

  addRevision(transactionId: Id, revision: Revision): Promise<void> {
    const stored = this.transactions.find(({ facts }) => facts.id === transactionId);
    if (stored === undefined) return Promise.reject(new Error('No Transaction has this id.'));
    // What the primary key refuses.
    if (stored.revisions.some(({ number }) => number === revision.number)) {
      return Promise.reject(new Error('The Transaction has a revision with this number already.'));
    }
    stored.revisions.push(structuredClone(revision));
    return Promise.resolve();
  }

  async addDeletion(transactionId: Id, deletion: Revision): Promise<void> {
    await this.addRevision(transactionId, deletion);
    const stored = this.transactions.find(({ facts }) => facts.id === transactionId);
    if (stored !== undefined) stored.deletedAt = deletion.recordedAt;
  }

  /** Holds nothing, because use-case tests run one request at a time. */
  lockById(id: Id): Promise<RecordedTransaction | undefined> {
    return this.findById(id);
  }

  findById(id: Id): Promise<RecordedTransaction | undefined> {
    const stored = this.transactions.find(({ facts }) => facts.id === id);
    if (stored === undefined) return Promise.resolve(undefined);
    const copy = structuredClone(stored);
    const { facts, revisions, deletedAt } = copy;
    const revision = currentOf(copy);
    const postings = revision.postings
      .filter(({ isCancelling }) => !isCancelling)
      .map(({ ledgerAccountId, amount, isCorrection }) => {
        const { ownerId, kind, heldId } = this.books.describe(ledgerAccountId);
        return {
          ledgerAccountId,
          ownerId,
          accountId: kind === 'account' ? heldId : null,
          categoryId: kind === 'category' ? heldId : null,
          balance: isBalanceKind(kind) ? kind : null,
          amount,
          isCorrection,
        };
      });
    // The adapter promises no order. So this reverses them, and a use case can't count on the
    // corrections coming last, as they were written.
    postings.reverse();
    const partyIds = new Set(
      revisions
        .flatMap((one) => one.postings)
        .map(({ ledgerAccountId }) => this.books.describe(ledgerAccountId).ownerId),
    );
    return Promise.resolve({ ...facts, revision: { ...revision, postings }, partyIds, deletedAt });
  }

  /**
   * Every Transaction at its current revision, the oldest first, so a test can check what was
   * written.
   */
  all(): Transaction[] {
    return this.transactions.map((stored) => ({ ...stored.facts, revision: currentOf(stored) }));
  }

  /** Every revision of every Transaction, the oldest first. A balance sums the Postings of all. */
  allRevisions(): Revision[] {
    return this.transactions.flatMap(({ revisions }) => revisions);
  }
}

/** The current revision: the last one, or the one before a delete's own. */
function currentOf({ revisions, deletedAt }: StoredTransaction): Revision {
  const current = revisions.at(deletedAt === null ? -1 : -2);
  if (current === undefined) throw new Error('The Transaction has no revision.');
  return current;
}

/**
 * Sums the Postings the fake repositories hold, and tells whether an Account has any from a
 * Transaction, as the adapter does with the rows in Postgres.
 */
export class InMemoryAccountBalances implements AccountBalances {
  constructor(
    private readonly books: InMemoryBooks,
    private readonly transactions: InMemoryTransactions,
  ) {}

  balancesOf(accountIds: readonly Id[]): Promise<Map<Id, AccountSums>> {
    const sums = new Map<Id, AccountSums>();
    const recorded = this.transactions.allRevisions().flatMap(({ postings }) => postings);
    const onOpenings = this.books.allOpenings().flatMap(({ postings }) => postings);
    for (const [accountId, ledgerAccountId] of this.books.allLedgerAccounts()) {
      if (!accountIds.includes(accountId)) continue;
      /** `null` for no Postings, as a sum over no rows is in Postgres. */
      const sumOf = (all: readonly Posting[]): number | null => {
        const own = all.filter((posting) => posting.ledgerAccountId === ledgerAccountId);
        return own.length === 0 ? null : own.reduce((sum, { amount }) => sum + amount, 0);
      };
      const balance = sumOf([...onOpenings, ...recorded]);
      if (balance !== null) sums.set(accountId, { balance, openingBalance: sumOf(onOpenings) });
    }
    return Promise.resolve(sums);
  }

  hasTransactions(accountId: Id): Promise<boolean> {
    const ledgerAccountId = this.books.allLedgerAccounts().get(accountId);
    const recorded = this.transactions.allRevisions().flatMap(({ postings }) => postings);
    return Promise.resolve(recorded.some((posting) => posting.ledgerAccountId === ledgerAccountId));
  }
}

/** The ledger's front desk over fakes. Pass the ones the test looks into. */
export function fakeLedger({
  clock,
  random,
  categories = new InMemoryCategories(),
  books = new InMemoryBooks(),
  transactions = new InMemoryTransactions(),
}: {
  clock: Clock;
  random: Random;
  categories?: InMemoryCategories;
  books?: InMemoryBooks;
  transactions?: InMemoryTransactions;
}): LedgerFrontDesk {
  const balances = new InMemoryAccountBalances(books, transactions);
  return new LedgerFrontDesk(categories, books, balances, clock, random);
}
