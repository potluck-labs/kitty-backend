import type { LinkCode } from '../domain/link-code.js';

/** Saves and finds Link codes. */
export interface LinkCodeRepository {
  /**
   * Saves a new code, and cancels at `now` the Group's older one that wasn't used, expired or not.
   * The Group must be one that `lockById` loaded in this unit of work.
   */
  add(linkCode: LinkCode, now: Date): Promise<void>;
  /**
   * The Link code with this text, or undefined when there is none or a newer one cancelled it. A
   * used or an expired one is found too. Its Group is held until this unit of work ends (local ADR
   * 0012), also when that Group has ended. A use case that also locks a User does that first.
   */
  lock(code: string): Promise<LinkCode | undefined>;
  /**
   * Saves a Link code that `lock` found in this unit of work. When it was used is all that can
   * have changed.
   */
  save(linkCode: LinkCode): Promise<void>;
}

export const LINK_CODE_REPOSITORY = Symbol('LinkCodeRepository');
