# A books table holds who a Book belongs to

A Book belongs to one User or to one Placeholder Member. Postings are append-only (ADR 0004), so who a Book belongs to must not be stored on a Posting, or a change of who it is would mean rewriting them. So a `books` table holds it, and nothing else does. `ledger_accounts` has a `book_id`, and a Posting has only a `ledger_account_id`, so a Posting reaches the User or Placeholder Member its Book belongs to through its Ledger account and its Book. `books` has a unique `user_id` and a unique `placeholder_member_id`, which points at `members`, and a check that exactly one of the two is set.

A Ledger account has a `kind`: `account`, `category`, `opening_balance`, `income`, `correction`, `shared`, or `loan`. An `account` one names an Account, and a `category` one names a Category, through foreign keys to `accounts` and `categories`. A `shared` or a `loan` one is the Shared or the Loan balance with one other Member, whom `other_member_id` names through a foreign key to `members`. Above zero means that the other Member owes the person the Book belongs to. The same debt is in both Books, with opposite signs. The other one is a Member and not a User, because a Member belongs to one Group, so debts stay apart for each Group. A Book has at most one of each of these two for each other Member, and at most one of each of `opening_balance`, `income`, and `correction`. A Posting on an Account is a Posting on that Account's Ledger account, so the foreign key to `accounts` is on the Ledger account, not on the Posting.

The database checks at commit that each Book's Postings on one parent sum to zero, with a deferred constraint trigger. A Posting's parent is a revision of a Transaction or an Account's opening (local ADR 0007). An opening balance is not a Transaction.

## Considered Options

- A column on each Posting for the User or Placeholder Member it belongs to. A balance query needs no join, but every new kind of person adds a column to the largest table, and Erasure and Claim would rewrite Postings to move them.
- The User or Placeholder Member on each Ledger account, with a `user_id` and later a `placeholder_member_id`. It saves one table, but the "exactly one" rule repeats on every Ledger account, and a Claim must update all of them.
- A single id with a kind column and no foreign key. Nothing would stop it from naming someone who doesn't exist.
- Postings that name an Account, a Category, or a fixed kind directly, with no Ledger account table. A balance would group by several nullable columns, and Ledger accounts with no row would have no id to point at.

## Consequences

- Nothing creates a Book at sign-up. The ledger module creates the Book of a User or a Placeholder Member, with its fixed Ledger accounts, the first time it writes for them. The unique `user_id` and `placeholder_member_id` make a racing second write wait for the first, then use the Book it made. A Transaction that writes to several Books could then deadlock with another one, so `placePostings` always makes the missing ones in one fixed order: first the Books, by the id of who each belongs to, then the Ledger accounts, by that id and what each holds.
- A Claim can move a Placeholder Member's Ledger accounts into the User's Book by changing their `book_id`, which rewrites no Posting. Erasure moves shared Postings to Ledger accounts in a Placeholder Member's Book. Both stay `SECURITY DEFINER` functions (ADR 0013).
- Nothing in the database checks that an `account` Ledger account sits in the Book of the User the Account belongs to. The domain keeps that rule.
- `accounts.opened_at` holds when an Account opened, and kitty_app can't update it. It is nullable, and it is a domain rule, not a database one, that only Untracked money may lack it, because it has no opening balance (ADR 0012). The database can't check this, because the row of a User's Account doesn't know whether it is Untracked money (local ADR 0003).
