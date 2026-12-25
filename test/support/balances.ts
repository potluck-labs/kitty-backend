import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import type { Backend } from './backend.js';

/** The Account balances of a User's Bank and Cash, as the ledger module gives them. */
export async function balancesOfBankAndCash(
  backend: Backend,
  { bank, cash }: { bank: Id; cash: Id },
) {
  const sums = await backend.get(LedgerFrontDesk).balancesOf([bank, cash]);
  return { bank: sums.get(bank)?.balance, cash: sums.get(cash)?.balance };
}
