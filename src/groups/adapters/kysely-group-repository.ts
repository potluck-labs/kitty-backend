import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import type { Groups } from '../../database/tables.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import { canBeStoredAsSent } from '../../shared/stored-text.js';
import type { GroupRepository } from '../application/group-repository.js';
import type { Group } from '../domain/group.js';

type GroupRow = Pick<Selectable<Groups>, 'id' | 'name' | 'owner_user_id' | 'personal_user_id'> & {
  invite_code: string | null;
};

/** Groups in `groups`, with their Members in `members` and their codes in `invite_codes`. */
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
  }

  async save(group: Group): Promise<void> {
    await this.database
      .get()
      .updateTable('groups')
      .set({ name: group.name })
      .where('id', '=', group.id)
      .execute();
    // Members are only added here, so the ones already there are left out.
    await this.insertMembers(group)
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute();
  }

  async findById(id: Id): Promise<Group | undefined> {
    const row = await this.activeGroups().where('groups.id', '=', id).executeTakeFirst();
    if (row === undefined) return undefined;
    const [group] = await this.withCurrentMembers([row]);
    return group;
  }

  async lockById(id: Id): Promise<Group | undefined> {
    // Not `for update`, for the same reason as in `lockByInviteCode`.
    await this.database
      .get()
      .selectFrom('groups')
      .select('id')
      .where('id', '=', id)
      .forNoKeyUpdate()
      .execute();
    // A query of its own, so it sees what the request before this one committed.
    return this.findById(id);
  }

  async lockByInviteCode(code: string): Promise<Group | undefined> {
    // Postgres refuses to compare such text, and no code has it.
    if (!canBeStoredAsSent(code)) return undefined;
    // Not `for update`, which would also hold up every new row that names the Group, such as a
    // Transaction.
    const locked = await this.database
      .get()
      .selectFrom('groups')
      .innerJoin('invite_codes', 'invite_codes.group_id', 'groups.id')
      .select('groups.id')
      .where('invite_codes.code', '=', code)
      .forNoKeyUpdate('groups')
      .executeTakeFirst();
    if (locked === undefined) return undefined;
    // A query of its own, so it sees what the request before this one committed. That can have
    // ended the Group or revoked the code.
    const group = await this.findById(locked.id);
    return group?.inviteCode === code ? group : undefined;
  }

  async listForUser(userId: Id): Promise<Group[]> {
    const rows = await this.activeGroups()
      .innerJoin('members', 'members.group_id', 'groups.id')
      .where('members.user_id', '=', userId)
      .where('members.left_at', 'is', null)
      // A UUIDv7 starts with its time, so this is the oldest first.
      .orderBy('groups.id')
      .execute();
    return this.withCurrentMembers(rows);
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
          name: member.name,
          name_key: member.nameKey,
        })),
      );
  }

  /** The Groups of these rows with their current Members, read in one query. */
  private async withCurrentMembers(rows: readonly GroupRow[]): Promise<Group[]> {
    // Postgres has no empty `in ()`.
    if (rows.length === 0) return [];
    const members = await this.database
      .get()
      .selectFrom('members')
      .select(['id', 'group_id', 'user_id', 'name', 'name_key'])
      .where(
        'group_id',
        'in',
        rows.map((row) => row.id),
      )
      .where('left_at', 'is', null)
      .orderBy('id')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      personalUserId: row.personal_user_id,
      inviteCode: row.invite_code,
      members: members
        .filter((member) => member.group_id === row.id)
        .map((member) => ({
          id: member.id,
          userId: member.user_id,
          name: member.name,
          nameKey: member.name_key,
        })),
    }));
  }
}
