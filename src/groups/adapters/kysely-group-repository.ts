import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import type { Groups, Members } from '../../database/tables.js';
import { isUniqueViolation } from '../../database/errors.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { canBeStoredAsSent } from '../../shared/stored-text.js';
import type { GroupRepository } from '../application/group-repository.js';
import { ChatAlreadyLinked, chatLinkIn, type Group, type Member } from '../domain/group.js';

type GroupRow = Pick<Selectable<Groups>, 'id' | 'name' | 'owner_user_id' | 'personal_user_id'> & {
  invite_code: string | null;
};

type MemberRow = Pick<
  Selectable<Members>,
  'id' | 'user_id' | 'untracked_money_id' | 'name' | 'name_key'
>;

/**
 * Groups in `groups`, with their Members in `members`, their codes in `invite_codes`, and their
 * chats in `chat_links`.
 */
@Injectable()
export class KyselyGroupRepository implements GroupRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async add(group: Group): Promise<void> {
    const db = this.database.get();
    // The key that says the Group owner is a Member is checked at commit (local ADR 0003).
    await db
      .insertInto('groups')
      .values({
        id: group.id,
        name: group.name,
        owner_user_id: group.ownerUserId,
        personal_user_id: group.personalUserId,
      })
      .execute();
    await this.insertMembers(group).execute();
    if (group.inviteCode !== null) {
      await db
        .insertInto('invite_codes')
        .values({ code: group.inviteCode, group_id: group.id })
        .execute();
    }
    await this.insertChatLinks(group);
  }

  async save(group: Group): Promise<void> {
    await this.database
      .get()
      .updateTable('groups')
      .set({ name: group.name })
      .where('id', '=', group.id)
      .execute();
    await this.saveMembers(group);
    await this.deleteChatLinks(group);
    await this.updateChatIds(group);
    await this.insertChatLinks(group);
  }

  async findById(id: Id): Promise<Group | undefined> {
    const row = await this.activeGroups().where('groups.id', '=', id).executeTakeFirst();
    return this.groupOf(row);
  }

  async findByChat(channel: Channel, chatId: string): Promise<Group | undefined> {
    // Postgres refuses to compare such text, and no link has it.
    if (!canBeStoredAsSent(chatId)) return undefined;
    const row = await this.activeGroups()
      .innerJoin('chat_links', 'chat_links.group_id', 'groups.id')
      .where('chat_links.channel', '=', channel)
      .where('chat_links.chat_id', '=', chatId)
      .executeTakeFirst();
    return this.groupOf(row);
  }

  async lockById(id: Id): Promise<Group | undefined> {
    // Not `for update`, which would also hold up every new row that names the Group, such as a
    // Transaction.
    await this.database
      .get()
      .selectFrom('groups')
      .select('id')
      .where('id', '=', id)
      .forNoKeyUpdate()
      .execute();
    // A query of its own, so it sees what the request before this one committed. That can have
    // ended the Group.
    return this.findById(id);
  }

  async lockByInviteCode(code: string): Promise<Group | undefined> {
    const group = await this.lockByCodeIn('invite_codes', code);
    // The code can have been revoked before this held the Group.
    return group?.inviteCode === code ? group : undefined;
  }

  lockByLinkCode(code: string): Promise<Group | undefined> {
    return this.lockByCodeIn('link_codes', code);
  }

  async lockByChat(channel: Channel, chatId: string): Promise<Group | undefined> {
    const found = await this.findByChat(channel, chatId);
    const group = found && (await this.lockById(found.id));
    // The chat can have got another id, or been unlinked, before this held the Group.
    return group && chatLinkIn(group, channel)?.chatId === chatId ? group : undefined;
  }

  async listForUser(userId: Id): Promise<Group[]> {
    const rows = await this.activeGroups()
      .innerJoin('members', 'members.group_id', 'groups.id')
      .where('members.user_id', '=', userId)
      .where('members.left_at', 'is', null)
      // A UUIDv7 starts with its time, so this is the oldest first.
      .orderBy('groups.id')
      .execute();
    return this.withMembersAndChats(rows);
  }

  /** Holds and loads the Group that has this code in this table, whatever became of the code. */
  private async lockByCodeIn(
    table: 'invite_codes' | 'link_codes',
    code: string,
  ): Promise<Group | undefined> {
    // Postgres refuses to compare such text, and no code has it.
    if (!canBeStoredAsSent(code)) return undefined;
    // Read without a lock, because a code never moves to another Group.
    const row = await this.database
      .get()
      .selectFrom(table)
      .select('group_id')
      .where('code', '=', code)
      .executeTakeFirst();
    return row === undefined ? undefined : this.lockById(row.group_id);
  }

  /** The Groups that haven't ended, each with its Invite code that isn't revoked. */
  private activeGroups() {
    return this.database
      .get()
      .selectFrom('groups')
      .leftJoin('invite_codes', (join) =>
        join
          .onRef('invite_codes.group_id', '=', 'groups.id')
          .on('invite_codes.revoked_at', 'is', null),
      )
      .select([
        'groups.id',
        'groups.name',
        'groups.owner_user_id',
        'groups.personal_user_id',
        'invite_codes.code as invite_code',
      ])
      .where('groups.ended_at', 'is', null);
  }

  private insertMembers(group: Group) {
    return this.database
      .get()
      .insertInto('members')
      .values(
        group.members.map((member) => ({
          id: member.id,
          group_id: group.id,
          user_id: member.userId,
          // The key to the Account is checked at commit (local ADR 0003).
          untracked_money_id: member.userId === null ? member.untrackedMoneyId : null,
          name: member.name,
          name_key: member.nameKey,
        })),
      );
  }

  /** Saves the new Members, and of the ones already there only a changed name and its match key. */
  private async saveMembers(group: Group): Promise<void> {
    await this.insertMembers(group)
      .onConflict((conflict) =>
        conflict
          .column('id')
          .doUpdateSet((eb) => ({
            name: eb.ref('excluded.name'),
            name_key: eb.ref('excluded.name_key'),
          }))
          .whereRef('members.name', 'is distinct from', 'excluded.name'),
      )
      .execute();
  }

  /** Deletes the links to the chats that the Group no longer has. */
  private async deleteChatLinks(group: Group): Promise<void> {
    const channels = group.chatLinks.map((link) => link.channel);
    await this.database
      .get()
      .deleteFrom('chat_links')
      .where('group_id', '=', group.id)
      // Postgres has no empty `not in ()`.
      .$if(channels.length > 0, (query) => query.where('channel', 'not in', channels))
      .execute();
  }

  /**
   * Saves the ids of the chats that got a new one. When another link has the new id, the unique
   * constraint's error goes on as it is. It is no `ChatAlreadyLinked`, which refuses a new chat.
   */
  private async updateChatIds(group: Group): Promise<void> {
    for (const link of group.chatLinks) {
      await this.database
        .get()
        .updateTable('chat_links')
        .set({ chat_id: link.chatId })
        .where('group_id', '=', group.id)
        .where('channel', '=', link.channel)
        .where('chat_id', '<>', link.chatId)
        .execute();
    }
  }

  /** Saves the chats the Group has no row for yet, and leaves the others as they are. */
  private async insertChatLinks(group: Group): Promise<void> {
    // Kysely has no empty `values ()`.
    if (group.chatLinks.length === 0) return;
    try {
      await this.database
        .get()
        .insertInto('chat_links')
        .values(
          group.chatLinks.map((link) => ({
            group_id: group.id,
            channel: link.channel,
            chat_id: link.chatId,
            title: link.title,
          })),
        )
        .onConflict((conflict) => conflict.columns(['group_id', 'channel']).doNothing())
        .execute();
    } catch (error) {
      // The chat has a link that `findByChat` didn't return: another request saved it since then,
      // or its Group has ended.
      if (isUniqueViolation(error, 'chat_links_one_group_per_chat')) throw new ChatAlreadyLinked();
      throw error;
    }
  }

  /** The whole Group of this row, or undefined when there is no row. */
  private async groupOf(row: GroupRow | undefined): Promise<Group | undefined> {
    if (row === undefined) return undefined;
    const [group] = await this.withMembersAndChats([row]);
    return group;
  }

  /** The Groups of these rows with their current Members and their chats, one query for each. */
  private async withMembersAndChats(rows: readonly GroupRow[]): Promise<Group[]> {
    // Postgres has no empty `in ()`.
    if (rows.length === 0) return [];
    const groupIds = rows.map((row) => row.id);
    const members = await this.database
      .get()
      .selectFrom('members')
      .select(['id', 'group_id', 'user_id', 'untracked_money_id', 'name', 'name_key'])
      .where('group_id', 'in', groupIds)
      .where('left_at', 'is', null)
      .orderBy('id')
      .execute();
    const links = await this.database
      .get()
      .selectFrom('chat_links')
      .select(['group_id', 'channel', 'chat_id', 'title'])
      .where('group_id', 'in', groupIds)
      .orderBy('channel')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      personalUserId: row.personal_user_id,
      inviteCode: row.invite_code,
      members: members.filter((member) => member.group_id === row.id).map(memberFromRow),
      chatLinks: links
        .filter((link) => link.group_id === row.id)
        .map((link) => ({
          channel: link.channel as Channel,
          chatId: link.chat_id,
          title: link.title,
        })),
    }));
  }
}

/** The User Member or Placeholder Member of this row. */
function memberFromRow(row: MemberRow): Member {
  const named = { id: row.id, name: row.name, nameKey: row.name_key };
  if (row.user_id !== null) return { ...named, userId: row.user_id };
  // A check on the table allows no such row, so this is a bug in the backend.
  if (row.untracked_money_id === null) throw new Error('A Member has no User and no Account.');
  return { ...named, userId: null, untrackedMoneyId: row.untracked_money_id };
}
