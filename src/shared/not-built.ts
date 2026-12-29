/**
 * The request is one the contract allows, but no ticket has built it yet. No rule refuses it, so
 * it becomes a logged `500`. Only an edit of an Expense, a Loan, or a Settlement still gets it, and
 * it goes when those are built.
 */
export class NotBuilt extends Error {
  constructor() {
    super('The backend cannot do this yet.');
    this.name = 'NotBuilt';
  }
}
