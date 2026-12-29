# A Posting says whether it cancels the revision before

Ana edits a Transfer from 40 EUR to 50 EUR. Revision 2 then holds Postings that cancel the 40 EUR, and new ones for the 50 EUR (ADR 0004). When both Accounts stay, each of them has one Posting above zero and one below on that revision. Nothing in the rows tells which of the two cancels, because ids made in the same millisecond have no order. So a read couldn't say which way the money moves now, or how much. A later migration couldn't fill it in either. Local ADR 0011 solved the same problem for corrections.

So `postings` has `is_cancelling`. It is true on each Posting that cancels one of the revision before, and false on every other. The others are the Postings in force, and they alone say what the Transaction is from that revision on. A Posting that cancels half of a correction keeps `is_correction`, so both marks are true on it.

A revision cancels only the Postings in force on the one before it. Those of older revisions are cancelled already. A sum counts every Posting, with no rule of its own.

The repository leaves the cancelling Postings out when it reads a Transaction. So the domain never sees one, and no function there can forget to skip them. The check `postings_cancelling_only_after_the_first_revision` keeps the mark off revision 1 and off the Postings of an opening. Following local ADR 0003, it is a declarative check on the row, not a trigger.

## Considered Options

- Computing the cancelling Postings again from the revision before, and taking them out on a read. It needs no column, but every reader must do it, statistics in SQL too.
- The id of the cancelled Posting instead of a yes or no. It says more, but nothing needs to know which one, and the sum of a revision already shows a mistake.
- The cancelling Postings on a revision of their own. An edit would then add two revisions, and the numbers that Channels see would skip one.

## Consequences

- To read what a Transaction says, take the Postings of its current revision that don't cancel, and leave its corrections out. To get a balance, leave nothing out.
- A cancelling Posting is on a revision with the new Transaction date, not with the date of what it cancels. So a statistic over a range of dates must take only the Postings in force on each current revision. A sum of all Postings in the range is wrong once an edit changes a date.
- The database doesn't check that the cancelling Postings match the revision before. The domain keeps that rule.
