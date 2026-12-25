# A Posting says whether it is part of a correction

A Transfer of 40 EUR from Bank to Cash puts 4000 on Cash and -4000 on Bank. When it happened before both of them opened, each side also gets a correction that gives the amount back (ADR 0012): -4000 on Cash and 4000 on Bank, each against the Correction Ledger account. Every Ledger account then holds one Posting of 4000 and one of -4000. Nothing else tells them apart, because ids made in the same millisecond have no order. So the stored rows couldn't say which Account the money left, and the contract's `from_account` and `to_account` need that. A later migration couldn't fill it in for them either.

So `postings` has `is_correction`. It is true on both Postings of a correction, and false on every other. The check `postings_correction_only_on_a_transaction` keeps it off the Postings of an opening. Following local ADR 0003, it is a declarative check on the row, not a trigger.

A correction is still an ordinary Posting among the others, in the same table and in the same list on a revision. So the sum behind a balance and the zero-sum check count it without a rule of their own.

## Considered Options

- Columns for the from and the to Account on the revision. They read back directly, but they say again what the Postings say, and the two could disagree (ADR 0004).
- The Correction Ledger account alone, with no new column. It marks only one side of each correction. The other side is on an Account, next to the Posting it corrects, and looks the same as one.

## Consequences

- To read back what a Transaction moved, and between which Ledger accounts, leave its corrections out. To get a balance, leave nothing out.
- The database doesn't check that corrections come in pairs, or that one side of each is on the Correction Ledger account. The domain keeps both rules.
