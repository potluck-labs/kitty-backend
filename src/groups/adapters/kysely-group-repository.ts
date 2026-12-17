import { Injectable } from '@nestjs/common';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Id } from '../../shared/ids.js';
import type { GroupRepository } from '../application/group-repository.js';
import type { Group } from '../domain/group.js';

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
    const db = this.database.get();
    const row = await db
      .selectFrom('groups')
      .select(['id', 'name', 'owner_user_id', 'personal_user_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (row === undefined) return undefined;

    const members = await db
      .selectFrom('members')
      .select(['id', 'user_id', 'name', 'name_key'])
      .where('group_id', '=', id)
      .where('left_at', 'is', null)
      .orderBy('id')
      .execute();

    return {
      id: row.id,
      name: row.name,
      ownerUserId: row.owner_user_id,
      personalUserId: row.personal_user_id,
      members: members.map((member) => ({
        id: member.id,
        userId: member.user_id,
        name: member.name,
        nameKey: member.name_key,
      })),
    };
  }
}
