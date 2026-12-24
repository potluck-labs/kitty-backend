-- migrate:up

-- The ledger's tables (ADR 0004): Books, their Ledger accounts, Transactions with their
-- revisions, and Postings. The ledger module owns them. Ids are UUIDv7 strings that the backend
-- makes, as in the first migration. kitty_owner owns everything below (ADR 0013).
SET LOCAL ROLE kitty_owner;

-- users module ---------------------------------------------------------------------------------

-- When the Account opened. An opening balance and every correction are dated against it, so it
-- is written once with the Account and never changes: kitty_app has no UPDATE on it. It is `null`
-- only for Untracked money, which has no opening balance (ADR 0012).
ALTER TABLE accounts ADD COLUMN opened_at timestamptz;

-- ledger module --------------------------------------------------------------------------------

-- The owner of each Book is a column here and nowhere else (local ADR 0006). Ledger accounts
-- point at the Book, and Postings at a Ledger account, so a new kind of owner, such as a
-- Placeholder Member, adds a column to this table and rewrites no Posting.
CREATE TABLE books (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  user_id uuid NOT NULL REFERENCES users (id),
  CONSTRAINT books_one_per_user UNIQUE (user_id)
);

-- Anything Postings add up to. A balance is the sum of the Postings on one Ledger account.
CREATE TABLE ledger_accounts (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  book_id uuid NOT NULL REFERENCES books (id),
  -- `account`: one of the owner's Accounts. `category`: the owner's Category total for one
  -- Category. `opening_balance`: the other side of every opening balance. `income`: money that
  -- enters from outside. `correction`: the other side of every correction (ADR 0012), kept apart
  -- so statistics can leave corrections out.
  kind text NOT NULL
    CHECK (kind IN ('account', 'category', 'opening_balance', 'income', 'correction')),
  account_id uuid REFERENCES accounts (id),
  category_id uuid REFERENCES categories (id),
  CONSTRAINT ledger_accounts_names_only_what_its_kind_needs CHECK (
    (account_id IS NOT NULL) = (kind = 'account')
    AND (category_id IS NOT NULL) = (kind = 'category')
  ),
  -- An Account has one Ledger account, in its owner's Book.
  CONSTRAINT ledger_accounts_account_id_key UNIQUE (account_id),
  CONSTRAINT ledger_accounts_category_id_key UNIQUE (book_id, category_id)
);

-- A Book has at most one of each Ledger account that names nothing.
CREATE UNIQUE INDEX ledger_accounts_one_of_each_kind_per_book
  ON ledger_accounts (book_id, kind)
  WHERE kind IN ('opening_balance', 'income', 'correction');

-- The facts of a Transaction that never change. Its amounts are only in Postings. An opening
-- balance is stored as a Transaction of kind `opening_balance`, so that changing it is a
-- revision like any edit.
CREATE TABLE transactions (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  kind text NOT NULL CHECK (
    kind IN ('expense', 'transfer', 'income', 'loan', 'settlement', 'opening_balance')
  ),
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

-- One signed amount in cents on one Ledger account, added by one revision. An edit adds
-- cancelling Postings and new ones, so no Posting ever changes.
CREATE TABLE postings (
  id uuid PRIMARY KEY CHECK (uuid_extract_version(id) = 7),
  transaction_id uuid NOT NULL,
  revision_number integer NOT NULL,
  ledger_account_id uuid NOT NULL REFERENCES ledger_accounts (id),
  amount bigint NOT NULL CHECK (amount <> 0),
  CONSTRAINT postings_revision_fkey FOREIGN KEY (transaction_id, revision_number)
    REFERENCES transaction_revisions (transaction_id, number)
);

-- Balances sum the Postings on a Ledger account.
CREATE INDEX postings_ledger_account_id_idx ON postings (ledger_account_id);
-- The revision's Postings, read back and checked for a zero sum.
CREATE INDEX postings_revision_idx ON postings (transaction_id, revision_number);

-- Each Book's Postings on one revision sum to zero. The domain keeps this rule, and the database
-- checks it at commit, once all of a revision's Postings are written.
CREATE FUNCTION postings_sum_to_zero_per_book() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  book uuid;
  total bigint;
BEGIN
  SELECT book_id INTO book FROM ledger_accounts WHERE id = NEW.ledger_account_id;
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
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER postings_sum_to_zero_per_book
  AFTER INSERT ON postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION postings_sum_to_zero_per_book();

-- kitty_app's rights ---------------------------------------------------------------------------

-- Postings and revisions are append-only. On a Transaction, kitty_app may only mark it deleted.
-- Erasure and Claim, the two exceptions to append-only, will be functions that kitty_owner owns.
GRANT SELECT, INSERT ON books TO kitty_app;
GRANT SELECT, INSERT ON ledger_accounts TO kitty_app;
GRANT SELECT, INSERT, UPDATE (deleted_at) ON transactions TO kitty_app;
GRANT SELECT, INSERT ON transaction_revisions TO kitty_app;
GRANT SELECT, INSERT ON postings TO kitty_app;

-- dbmate records this migration in schema_migrations next, as the role that logged in.
RESET ROLE;

-- migrate:down
