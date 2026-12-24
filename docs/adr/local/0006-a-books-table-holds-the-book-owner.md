# A books table holds the Book owner

A Book belongs to one User now, and from milestone 3 it can belong to a Placeholder Member instead. Postings are append-only (ADR 0004), so the owner must not live on a Posting, or adding Placeholder Members would mean rewriting them. So a `books` table holds the owner, and nothing else does. `ledger_accounts` has a `book_id`, and a Posting has only a `ledger_account_id`, so a Posting reaches its owner through its Ledger account and its Book. Today `books.user_id` is NOT NULL and unique. Milestone 3 drops the NOT NULL, adds a unique `placeholder_member_id` that points at `members`, and adds a check that exactly one of the two is set. None of that touches a Ledger account or a Posting.

A Ledger account has a `kind`: `account`, `category`, `opening_balance`, `income`, or `correction`. An `account` one names an Account, and a `category` one names a Category, through foreign keys to `accounts` and `categories`. A Book has at most one of each of the other three. Milestone 4 adds the kinds for what one Member owes another, with a column that names the other Member. A Posting on an Account is a Posting on that Account's Ledger account, so the foreign key to `accounts` is on the Ledger account, not on the Posting.

The database checks at commit that each Book's Postings on one revision sum to zero, with a deferred constraint trigger. An opening balance is stored as a Transaction of kind `opening_balance`, so that changing its amount is a revision like any edit. Statistics never read that kind.

## Considered Options

- An owner column on each Posting. A balance query needs no join, but every new kind of owner adds a column to the largest table, and Erasure and Claim would rewrite Postings to move them.
- An owner on each Ledger account, with a `user_id` and later a `placeholder_member_id`. It saves one table, but the "exactly one owner" rule repeats on every Ledger account, and a Claim must update all of them.
- A single `owner_id` with an `owner_kind` and no foreign key. Nothing would stop an owner that doesn't exist.
- Postings that name an Account, a Category, or a fixed kind directly, with no Ledger account table. A balance would group by several nullable columns, and Ledger accounts with no row would have no id to point at.

## Consequences

- Nothing creates a Book at sign-up. The ledger module creates a User's Book and its fixed Ledger accounts the first time it writes for them, and the unique `user_id` makes a racing second write fail and retry.
- A Claim can move a Placeholder Member's Ledger accounts into the User's Book by changing their `book_id`, which rewrites no Posting. Erasure moves shared Postings to Ledger accounts in a Placeholder Member's Book. Both stay `SECURITY DEFINER` functions (ADR 0013).
- Nothing in the database checks that an `account` Ledger account sits in the Book of the Account's owner. The domain keeps that rule.
- `accounts.opened_at` holds when an Account opened. kitty_app can't update it, and it is `null` only for Untracked money, which has no opening balance (ADR 0012).
