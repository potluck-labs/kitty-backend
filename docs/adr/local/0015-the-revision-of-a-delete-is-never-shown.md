# The revision of a delete is never shown

Ana edits an Expense and then Ben deletes it. The delete adds revision 3, which holds Postings that cancel revision 2 and nothing else (ADR 0004). It also keeps that Ben deleted it, and when. But `GET` must show the Expense as it was before the delete, at revision 2, and the `ETag` stays `"2"` too. Revision 3 has no Posting in force, so nothing could be read from it anyway: no amount, no Payer, no Shares.

So the current revision of a Transaction is its last one while `deleted_at` is null, and the one before that once it is set. The repository decides this when it reads a Transaction, and gives `deletedAt` next to the revision. Every other rule then works on a deleted Transaction as on any other: who may read it, who may change it, and what each Member sees.

The two are written in one step, `addDeletion`, so a Transaction never has one without the other. Nothing adds a revision after a delete, because every change locks the Transaction first and then refuses a deleted one.

## Considered Options

- A mark on the revision, as `is_cancelling` is on a Posting. It would say the same as `deleted_at`, and the two could disagree.
- The cancelling Postings on the last revision itself, with no revision for the delete. Then nothing says who deleted the Transaction, and the Postings in force on that revision would have to be told apart from cancelled ones.

## Consequences

- A query that looks for the current revision must look at `deleted_at` too. The highest number alone is wrong for a deleted Transaction.
- A statistic over Postings in force must leave deleted Transactions out. The Postings of the revision before a delete don't say that they are cancelled. A sum of every Posting on a Ledger account needs no such rule.
- The database doesn't check that a Transaction with `deleted_at` has a revision of its own for the delete. The domain keeps that rule.
