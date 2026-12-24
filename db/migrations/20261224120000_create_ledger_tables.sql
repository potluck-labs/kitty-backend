-- migrate:up

-- The ledger's tables (ADR 0004): Books, their Ledger accounts, Transactions with their
-- revisions, Account openings, and Postings. The ledger module owns them. Ids are UUIDv7 strings
-- that the backend makes, as in the first migration.

-- users module ---------------------------------------------------------------------------------

-- When the Account opened. An opening balance and every correction are dated against it, so it
-- is written once with the Account and never changes: kitty_app has no UPDATE on it.
-- Domain rule, not checked here: only Untracked money may have no opening time, because it has
-- no opening balance (ADR 0012). Every other Account has one. The database can't check it,
-- because an Account row doesn't know it is Untracked money (local ADR 0003).
ALTER TABLE accounts ADD COLUMN opened_at timestamptz;

-- ledger module --------------------------------------------------------------------------------

-- Who a Book belongs to is a column here and nowhere else (local ADR 0006). Ledger accounts point
-- at the Book, and Postings at a Ledger account, so letting a Book belong to a Placeholder Member
-- later adds a column to this table and rewrites no Posting.
CREATE TABLE books (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  user_id uuid NOT NULL REFERENCES users (id),
  CONSTRAINT books_one_per_user UNIQUE (user_id)
);

-- Anything Postings add up to. A balance is the sum of the Postings on one Ledger account.
CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  book_id uuid NOT NULL REFERENCES books (id),
  -- `account`: one Account of the User the Book belongs to. `category`: that User's Category
  -- total for one Category. `opening_balance`: the other side of every opening balance.
  -- `income`: money that enters from outside. `correction`: the other side of every correction
  -- (ADR 0012), kept apart so statistics can leave corrections out.
  kind text NOT NULL
    CHECK (kind IN ('account', 'category', 'opening_balance', 'income', 'correction')),
  account_id uuid REFERENCES accounts (id),
  category_id uuid REFERENCES categories (id),
  CONSTRAINT ledger_accounts_names_only_what_its_kind_needs CHECK (
    (account_id IS NOT NULL) = (kind = 'account')
    AND (category_id IS NOT NULL) = (kind = 'category')
  ),
  -- An Account has one Ledger account, in the Book of the User it belongs to.
  CONSTRAINT ledger_accounts_account_id_key UNIQUE (account_id),
  CONSTRAINT ledger_accounts_category_id_key UNIQUE (book_id, category_id)
);

-- A Book has at most one of each Ledger account that names nothing.
CREATE UNIQUE INDEX ledger_accounts_one_of_each_kind_per_book
  ON ledger_accounts (book_id, kind)
  WHERE kind IN ('opening_balance', 'income', 'correction');

-- The facts of a Transaction that never change. Its amounts are only in Postings. An opening
-- balance is not a Transaction (local ADR 0007): its Postings belong to an Account opening.
CREATE TABLE transactions (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  kind text NOT NULL CHECK (kind IN ('expense', 'transfer', 'income', 'loan', 'settlement')),
  group_id uuid NOT NULL REFERENCES groups (id),
  -- A Member, not a User: Erasure hands the Member row to a Placeholder Member, so this keeps
  -- pointing at the right person (ADR 0009).
  recorded_by_member_id uuid NOT NULL REFERENCES members (id),
  recorded_at timestamptz NOT NULL,
  deleted_at timestamptz
);

-- The history of a Transaction. Each edit or delete adds a revision, numbered from 1, with the
-- facts as they are from then on.
CREATE TABLE transaction_revisions (
  transaction_id uuid NOT NULL REFERENCES transactions (id),
  number integer NOT NULL CHECK (number >= 1),
  author_member_id uuid NOT NULL REFERENCES members (id),
  recorded_at timestamptz NOT NULL,
  happened_at timestamptz NOT NULL,
  -- The Transaction date, from `happened_at` in the time zone of whoever set it (ADR 0014).
  happened_on date NOT NULL,
  category_id uuid REFERENCES categories (id),
  merchant text,
  note text CHECK (char_length(note) <= 200),
  -- An Expense's Split in the form it was sent, so it can be shown and edited the same way.
  split jsonb CHECK (jsonb_typeof(split) = 'object'),
  PRIMARY KEY (transaction_id, number)
);

-- Statistics query ranges of Transaction dates.
CREATE INDEX transaction_revisions_happened_on_idx ON transaction_revisions (happened_on);

-- An Account's opening (local ADR 0007): the parent of its opening balance Postings, one on the
-- Account's Ledger account and one against the Book's Opening balance Ledger account (the domain
-- keeps that rule). An Account has at most one, and Untracked money has none. The opening time
-- is `accounts.opened_at`, stored there once, so it is not repeated here. Changing the opening
-- balance adds cancelling Postings and new ones to the same opening.
CREATE TABLE account_openings (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  account_id uuid NOT NULL REFERENCES accounts (id),
  -- The opening's date, from `opened_at` in the User's time zone when the Account is made
  -- (ADR 0014).
  opened_on date NOT NULL,
  CONSTRAINT account_openings_account_id_key UNIQUE (account_id)
);

-- One signed amount in cents on one Ledger account. It belongs to exactly one parent: a revision
-- of a Transaction, or an Account opening. An edit adds cancelling Postings and new ones, so no
-- Posting ever changes.
CREATE TABLE postings (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  transaction_id uuid,
  revision_number integer,
  account_opening_id uuid REFERENCES account_openings (id),
  ledger_account_id uuid NOT NULL REFERENCES ledger_accounts (id),
  amount bigint NOT NULL CHECK (amount <> 0),
  CONSTRAINT postings_revision_fkey FOREIGN KEY (transaction_id, revision_number)
    REFERENCES transaction_revisions (transaction_id, number),
  -- Exactly one parent, a check on the row rather than a trigger (local ADR 0003). The revision
  -- columns are both set or both null, so the key above is never checked on half a pair.
  CONSTRAINT postings_one_parent CHECK (
    (transaction_id IS NOT NULL AND revision_number IS NOT NULL AND account_opening_id IS NULL)
    OR (transaction_id IS NULL AND revision_number IS NULL AND account_opening_id IS NOT NULL)
  )
);

-- Balances sum the Postings on a Ledger account.
CREATE INDEX postings_ledger_account_id_idx ON postings (ledger_account_id);
-- A parent's Postings, read back and checked for a zero sum.
CREATE INDEX postings_revision_idx ON postings (transaction_id, revision_number);
CREATE INDEX postings_account_opening_id_idx ON postings (account_opening_id);

-- Each Book's Postings on one parent, a revision or an Account opening, sum to zero. The domain
-- keeps this rule, and the database checks it at commit, once all of the parent's Postings are
-- written.
CREATE FUNCTION postings_sum_to_zero_per_book() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  book uuid;
  total bigint;
BEGIN
  SELECT book_id INTO book FROM ledger_accounts WHERE id = NEW.ledger_account_id;
  IF NEW.account_opening_id IS NULL THEN
    SELECT sum(p.amount) INTO total
      FROM postings p
      JOIN ledger_accounts la ON la.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.transaction_id
        AND p.revision_number = NEW.revision_number
        AND la.book_id = book;
    IF total <> 0 THEN
      RAISE EXCEPTION 'The Postings of Book % on revision % of Transaction % sum to %, not 0.',
          book, NEW.revision_number, NEW.transaction_id, total
        USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_sum_to_zero_per_book';
    END IF;
  ELSE
    SELECT sum(p.amount) INTO total
      FROM postings p
      JOIN ledger_accounts la ON la.id = p.ledger_account_id
      WHERE p.account_opening_id = NEW.account_opening_id
        AND la.book_id = book;
    IF total <> 0 THEN
      RAISE EXCEPTION 'The Postings of Book % on Account opening % sum to %, not 0.',
          book, NEW.account_opening_id, total
        USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_sum_to_zero_per_book';
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER postings_sum_to_zero_per_book
  AFTER INSERT ON postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION postings_sum_to_zero_per_book();

-- kitty_app's rights ---------------------------------------------------------------------------

-- Postings, revisions, and Account openings are append-only. On a Transaction, kitty_app may only
-- mark it deleted. Erasure and Claim, the two exceptions to append-only, will be functions that
-- kitty_owner owns.
GRANT SELECT, INSERT ON books TO kitty_app;
GRANT SELECT, INSERT ON ledger_accounts TO kitty_app;
GRANT SELECT, INSERT, UPDATE (deleted_at) ON transactions TO kitty_app;
GRANT SELECT, INSERT ON transaction_revisions TO kitty_app;
GRANT SELECT, INSERT ON account_openings TO kitty_app;
GRANT SELECT, INSERT ON postings TO kitty_app;

-- migrate:down
