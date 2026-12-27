import { Injectable } from '@nestjs/common';
import type { Selectable } from 'kysely';
import type { Groups } from '../../database/tables.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { GroupRepository } from '../application/group-repository.js';
import type { Group } from '../domain/group.js';

type GroupRow = Pick<Selectable<Groups>, 'id' | 'name' | 'owner_user_id' | 'personal_user_id'>;

/** Groups in `groups`, with their Members in `members`. */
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
    await db
      .insertInto('members')
      .values(
        group.members.map((member) => ({
          id: member.id,
          group_id: group.id,
          user_id: member.userId,
          name: member.name,
          name_key: member.nameKey,
        })),
      )
      .execute();
  }

  async findById(id: Id): Promise<Group | undefined> {
    const row = await this.database
      .get()
      .selectFrom('groups')
      .select(['id', 'name', 'owner_user_id', 'personal_user_id'])
      .where('id', '=', id)
      .where('ended_at', 'is', null)
      .executeTakeFirst();
    if (row === undefined) return undefined;
    const [group] = await this.withCurrentMembers([row]);
    return group;
  }

  async listForUser(userId: Id): Promise<Group[]> {
    const rows = await this.database
      .get()
      .selectFrom('groups')
      .innerJoin('members', 'members.group_id', 'groups.id')
      .select(['groups.id', 'groups.name', 'groups.owner_user_id', 'groups.personal_user_id'])
      .where('members.user_id', '=', userId)
      .where('members.left_at', 'is', null)
      .where('groups.ended_at', 'is', null)
      // A UUIDv7 starts with its time, so this is the oldest first.
      .orderBy('groups.id')
      .execute();
    return this.withCurrentMembers(rows);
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
