# An opening balance belongs to the Account's opening, not to a Transaction

An opening balance is two Postings: one on the Account's Ledger account and one against the Opening balance Ledger account, summing to zero (ADR 0012). It is not a Transaction. The glossary says every Transaction is exactly one of Expense, Transfer, Income, Loan, or Settlement, and an opening balance is none of them: no money moves, it has no Group, no Member records it, and statistics never read it. Storing it as a Transaction would add a sixth kind that every reader of `transactions` has to leave out.

So a Posting belongs to exactly one parent: a revision of a Transaction, or an Account's opening. `account_openings` has a UUIDv7 `id`, a unique `account_id`, so an Account has at most one opening, and `opened_on`, the date ADR 0014 gives an opening balance. The opening time stays in `accounts.opened_at` alone, written once and never changed. `postings` has a nullable `(transaction_id, revision_number)` pair and a nullable `account_opening_id`, each with its foreign key, and the check `postings_one_parent` requires exactly one of them, with both halves of the pair set or neither. Following local ADR 0003, the rule is a declarative check on the row, not a trigger. The deferred zero-sum trigger checks each Book's Postings per parent.

ADR 0012 lets an opening balance's amount change. A change adds cancelling Postings and new ones to the same opening, so Postings stay append-only and `kitty_app` keeps only `SELECT` and `INSERT` on them and on `account_openings`.

Every Account but Untracked money gets an opening balance, even when it is 0, so its opening always has two Postings to read and to cancel. A Posting of 0 is therefore allowed on an opening. On a Transaction it stays refused, because it would move no money. The check `postings_zero_only_on_an_opening` holds both.

## Considered Options

- A Transaction of kind `opening_balance`, with a revision for each change. It reuses revisions, but it breaks the glossary's five kinds, needs a Group and a recording Member that don't exist for an opening, and every statistics query must filter it out.
- Postings that point straight at `accounts`, with no openings table. It saves a table, but nothing would hold the opening's date, and "at most one opening" would have no row to be unique on.
- A separate `opening_postings` table. Each parent stays NOT NULL, but a balance would have to sum two tables, which breaks ADR 0004's single place for amounts.

## Consequences

- An opening's Postings record no change time or author. If the history of opening changes must be shown, a later migration can add a column to `postings` or an opening revision without rewriting a Posting.
- The database doesn't check that an opening's Postings use only the Account's Ledger account and the Opening balance Ledger account, or that a Transaction's never use the Opening balance one. The domain keeps both rules.
- Untracked money has no opening row and a null `opened_at`. Every other Account gets both when it is created, and that is a domain rule too.
