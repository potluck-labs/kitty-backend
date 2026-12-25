# A Transfer or an Income is stored with no Group

A Transfer or an Income touches only one User's money, and the contract gives it no Group and `recorded_by: null`. So its row in `transactions` has a null `group_id` and a null `recorded_by_member_id`, and its revisions have a null `author_member_id`. An Expense, a Loan, and a Settlement always have a Group and the Member who recorded them. The check `transactions_no_group_only_on_transfers_and_income` holds both halves. Following local ADR 0003, it is a declarative check on the row, not a trigger.

No column says which User such a Transaction belongs to. Its Postings are on Ledger accounts in that User's Book, and the Book holds who it belongs to (local ADR 0006). That stays the only place.

## Considered Options

- The sender's Personal Group, with their Member there as the one who recorded it. It needs no migration, but it stores a Group the contract says isn't there. Every query by Group, and the response, would have to leave it out again by kind.
- A column on `transactions` for the User who recorded it. It saves a join, but it says a second time who the Transaction belongs to, and the two could disagree.

## Consequences

- One argument of local ADR 0007 no longer holds: that an opening balance isn't a Transaction because it has no Group and no Member records it. A Transfer and an Income now have neither, and they are Transactions. Its decision still stands on its other arguments: an opening balance is none of the five kinds, no money moves, and statistics never read it.
- To find a User's own Transfers and Income, start from their Book, not from a Group. Erasure, which removes them (ADR 0009), must do the same.
- The database doesn't check that a revision's author is null exactly when its Transaction has no Group, because a revision's row doesn't know the Group. It would take a trigger, or a column that repeats the fact on both tables. The domain keeps that rule.
