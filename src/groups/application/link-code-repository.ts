import type { LinkCode } from '../domain/link-code.js';

/** Saves and finds Link codes. */
export interface LinkCodeRepository {
  /**
   * Saves a new code, and cancels at `now` the Group's older one that wasn't used, expired or not.
   * The Group must be held in this unit of work.
   */
  add(linkCode: LinkCode, now: Date): Promise<void>;
  /**
   * The Link code with this text, or undefined when there is none or a newer one cancelled it. A
   * used or an expired one is found too. A use case that changes the code holds its Group first, with
   * `lockByLinkCode`, so this sees what the request before it did to the code.
   */
  find(code: string): Promise<LinkCode | undefined>;
  /**
   * Saves a Link code that `find` found while its Group was held in this unit of work. When it was
   * used is all that can have changed.
   */
  save(linkCode: LinkCode): Promise<void>;
}

export const LINK_CODE_REPOSITORY = Symbol('LinkCodeRepository');
