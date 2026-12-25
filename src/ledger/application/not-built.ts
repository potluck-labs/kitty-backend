/**
 * The request is one the contract allows, but no ticket has built it yet. No rule refuses it, so
 * it becomes a logged `500`. It goes when every kind of Transaction can be recorded, and an
 * Expense with any Payer and any Shares.
 */
export class NotBuilt extends Error {
  constructor() {
    super('The backend cannot do this yet.');
    this.name = 'NotBuilt';
  }
}
