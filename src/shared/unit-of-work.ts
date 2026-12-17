/**
 * Makes a use case's saves all or nothing (ADR 0007). The database adapters join the database
 * transaction on their own, so a use case only wraps its work in `allOrNothing`.
 */
export interface UnitOfWork {
  /** Runs the work in one database transaction, and undoes every write in it if it throws. */
  allOrNothing<T>(work: () => Promise<T>): Promise<T>;
}

export const UNIT_OF_WORK = Symbol('UnitOfWork');
