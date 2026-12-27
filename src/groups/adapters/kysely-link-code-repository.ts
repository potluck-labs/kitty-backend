import { Injectable } from '@nestjs/common';
import { CurrentDatabase } from '../../database/transactions.js';
import { canBeStoredAsSent } from '../../shared/stored-text.js';
import type { LinkCodeRepository } from '../application/link-code-repository.js';
import type { LinkCode } from '../domain/link-code.js';

/** Link codes in `link_codes`. */
@Injectable()
export class KyselyLinkCodeRepository implements LinkCodeRepository {
  constructor(private readonly database: CurrentDatabase) {}

  async add(linkCode: LinkCode, now: Date): Promise<void> {
    const db = this.database.get();
    // First, because a Group has only one code that is neither used nor cancelled.
    await db
      .updateTable('link_codes')
      .set({ cancelled_at: now })
      .where('group_id', '=', linkCode.groupId)
      .where('used_at', 'is', null)
      .where('cancelled_at', 'is', null)
      .execute();
    await db
      .insertInto('link_codes')
      .values({
        code: linkCode.code,
        group_id: linkCode.groupId,
        expires_at: linkCode.expiresAt,
        used_at: linkCode.usedAt,
      })
      .execute();
  }

  async find(code: string): Promise<LinkCode | undefined> {
    // Postgres refuses to compare such text, and no code has it.
    if (!canBeStoredAsSent(code)) return undefined;
    const row = await this.database
      .get()
      .selectFrom('link_codes')
      .select(['code', 'group_id', 'expires_at', 'used_at'])
      .where('code', '=', code)
      .where('cancelled_at', 'is', null)
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : {
          code: row.code,
          groupId: row.group_id,
          expiresAt: row.expires_at,
          usedAt: row.used_at,
        };
  }

  async save(linkCode: LinkCode): Promise<void> {
    await this.database
      .get()
      .updateTable('link_codes')
      .set({ used_at: linkCode.usedAt })
      .where('code', '=', linkCode.code)
      .execute();
  }
}
