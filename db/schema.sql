\restrict dbmate

-- Dumped from database version 18.7
-- Dumped by pg_dump version 18.7

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: postings_sum_to_zero_per_book(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.postings_sum_to_zero_per_book() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account_openings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account_openings (
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    opened_on date NOT NULL,
    CONSTRAINT account_openings_id_check CHECK ((uuid_extract_version(id) = 7))
);


--
-- Name: accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.accounts (
    id uuid NOT NULL,
    user_id uuid,
    name text NOT NULL,
    name_key text NOT NULL,
    closed_at timestamp with time zone,
    deleted_at timestamp with time zone,
    opened_at timestamp with time zone,
    placeholder_member_id uuid,
    CONSTRAINT accounts_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT accounts_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 64))),
    CONSTRAINT accounts_name_key_check CHECK ((name_key <> ''::text)),
    CONSTRAINT accounts_one_owner CHECK ((num_nonnulls(user_id, placeholder_member_id) = 1))
);


--
-- Name: books; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.books (
    id uuid NOT NULL,
    user_id uuid,
    placeholder_member_id uuid,
    CONSTRAINT books_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT books_one_owner CHECK ((num_nonnulls(user_id, placeholder_member_id) = 1))
);


--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    name text NOT NULL,
    name_key text NOT NULL,
    sort_order integer NOT NULL,
    CONSTRAINT categories_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT categories_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 32))),
    CONSTRAINT categories_name_key_check CHECK ((name_key <> ''::text)),
    CONSTRAINT categories_sort_order_check CHECK ((sort_order >= 0))
);


--
-- Name: channel_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.channel_identities (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    channel text NOT NULL,
    channel_user_id text NOT NULL,
    username text,
    CONSTRAINT channel_identities_channel_check CHECK ((channel = 'telegram'::text)),
    CONSTRAINT channel_identities_channel_user_id_check CHECK ((channel_user_id <> ''::text)),
    CONSTRAINT channel_identities_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT channel_identities_username_check CHECK (((username <> ''::text) AND (username !~~ '@%'::text)))
);


--
-- Name: chat_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_links (
    group_id uuid NOT NULL,
    channel text NOT NULL,
    chat_id text NOT NULL,
    title text NOT NULL,
    CONSTRAINT chat_links_channel_check CHECK ((channel = 'telegram'::text)),
    CONSTRAINT chat_links_chat_id_check CHECK ((chat_id <> ''::text))
);


--
-- Name: groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.groups (
    id uuid NOT NULL,
    name text NOT NULL,
    owner_user_id uuid NOT NULL,
    personal_user_id uuid,
    ended_at timestamp with time zone,
    CONSTRAINT groups_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT groups_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 64))),
    CONSTRAINT groups_personal_group_is_owned_by_its_user CHECK ((personal_user_id = owner_user_id))
);


--
-- Name: idempotent_responses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idempotent_responses (
    channel text NOT NULL,
    idempotency_key text NOT NULL,
    fingerprint bytea NOT NULL,
    state text NOT NULL,
    status smallint,
    headers jsonb,
    body text,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT idempotent_responses_channel_check CHECK ((channel = 'telegram'::text)),
    CONSTRAINT idempotent_responses_fingerprint_check CHECK ((octet_length(fingerprint) = 32)),
    CONSTRAINT idempotent_responses_headers_check CHECK ((jsonb_typeof(headers) = 'object'::text)),
    CONSTRAINT idempotent_responses_idempotency_key_check CHECK ((idempotency_key <> ''::text)),
    CONSTRAINT idempotent_responses_response_only_when_done CHECK (
CASE state
    WHEN 'in_progress'::text THEN ((status IS NULL) AND (headers IS NULL) AND (body IS NULL))
    ELSE ((status IS NOT NULL) AND (headers IS NOT NULL) AND (body IS NOT NULL))
END),
    CONSTRAINT idempotent_responses_state_check CHECK ((state = ANY (ARRAY['in_progress'::text, 'done'::text]))),
    CONSTRAINT idempotent_responses_status_check CHECK (((status >= 200) AND (status <= 499)))
);


--
-- Name: invite_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invite_codes (
    code text NOT NULL,
    group_id uuid NOT NULL,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT invite_codes_code_check CHECK ((code ~ '^[A-Za-z0-9_-]{22,32}$'::text))
);


--
-- Name: ledger_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ledger_accounts (
    id uuid NOT NULL,
    book_id uuid NOT NULL,
    kind text NOT NULL,
    account_id uuid,
    category_id uuid,
    other_member_id uuid,
    CONSTRAINT ledger_accounts_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT ledger_accounts_kind_check CHECK ((kind = ANY (ARRAY['account'::text, 'category'::text, 'opening_balance'::text, 'income'::text, 'correction'::text, 'shared'::text, 'loan'::text]))),
    CONSTRAINT ledger_accounts_names_only_what_its_kind_needs CHECK ((((account_id IS NOT NULL) = (kind = 'account'::text)) AND ((category_id IS NOT NULL) = (kind = 'category'::text)) AND ((other_member_id IS NOT NULL) = (kind = ANY (ARRAY['shared'::text, 'loan'::text])))))
);


--
-- Name: link_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.link_codes (
    code text NOT NULL,
    group_id uuid NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    CONSTRAINT link_codes_code_check CHECK ((code ~ '^[A-Za-z0-9_-]{22,32}$'::text)),
    CONSTRAINT link_codes_not_used_and_cancelled CHECK (((used_at IS NULL) OR (cancelled_at IS NULL)))
);


--
-- Name: members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.members (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    user_id uuid,
    name text NOT NULL,
    name_key text NOT NULL,
    left_at timestamp with time zone,
    untracked_money_id uuid,
    CONSTRAINT members_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT members_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 64))),
    CONSTRAINT members_name_key_check CHECK ((name_key <> ''::text)),
    CONSTRAINT members_user_or_placeholder CHECK (((user_id IS NULL) = (untracked_money_id IS NOT NULL)))
);


--
-- Name: notice_acceptances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notice_acceptances (
    user_id uuid NOT NULL,
    version integer NOT NULL,
    accepted_at timestamp with time zone NOT NULL,
    CONSTRAINT notice_acceptances_version_check CHECK ((version >= 1))
);


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid NOT NULL,
    channel text NOT NULL,
    type text NOT NULL,
    recipient_kind text NOT NULL,
    recipient_user_id uuid,
    recipient_external_id text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    leased_until timestamp with time zone,
    acked_at timestamp with time zone,
    ack_result text,
    recipient_group_id uuid,
    CONSTRAINT notifications_ack_has_a_time_and_a_result CHECK (((acked_at IS NULL) = (ack_result IS NULL))),
    CONSTRAINT notifications_ack_result_check CHECK ((ack_result = ANY (ARRAY['delivered'::text, 'unreachable'::text]))),
    CONSTRAINT notifications_channel_check CHECK ((channel = 'telegram'::text)),
    CONSTRAINT notifications_data_check CHECK ((jsonb_typeof(data) = 'object'::text)),
    CONSTRAINT notifications_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT notifications_recipient_external_id_check CHECK ((recipient_external_id <> ''::text)),
    CONSTRAINT notifications_recipient_kind_check CHECK ((recipient_kind = ANY (ARRAY['user'::text, 'group'::text]))),
    CONSTRAINT notifications_recipient_names_only_what_its_kind_needs CHECK ((((recipient_user_id IS NOT NULL) = (recipient_kind = 'user'::text)) AND ((recipient_group_id IS NOT NULL) = (recipient_kind = 'group'::text)))),
    CONSTRAINT notifications_type_check CHECK ((type = ANY (ARRAY['transaction_recorded'::text, 'untracked_money_added'::text, 'transaction_edited'::text, 'transaction_deleted'::text, 'member_joined'::text, 'group_renamed'::text, 'chat_linked'::text, 'chat_unlinked'::text])))
);


--
-- Name: postings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.postings (
    id uuid NOT NULL,
    transaction_id uuid,
    revision_number integer,
    account_opening_id uuid,
    ledger_account_id uuid NOT NULL,
    amount bigint NOT NULL,
    is_correction boolean DEFAULT false NOT NULL,
    is_cancelling boolean DEFAULT false NOT NULL,
    CONSTRAINT postings_cancelling_only_after_the_first_revision CHECK (((NOT is_cancelling) OR ((transaction_id IS NOT NULL) AND (revision_number > 1)))),
    CONSTRAINT postings_correction_only_on_a_transaction CHECK (((NOT is_correction) OR (transaction_id IS NOT NULL))),
    CONSTRAINT postings_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT postings_one_parent CHECK ((((transaction_id IS NOT NULL) AND (revision_number IS NOT NULL) AND (account_opening_id IS NULL)) OR ((transaction_id IS NULL) AND (revision_number IS NULL) AND (account_opening_id IS NOT NULL)))),
    CONSTRAINT postings_zero_only_on_an_opening CHECK (((amount <> 0) OR (account_opening_id IS NOT NULL)))
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying NOT NULL
);


--
-- Name: transaction_revisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.transaction_revisions (
    transaction_id uuid NOT NULL,
    number integer NOT NULL,
    author_member_id uuid,
    recorded_at timestamp with time zone NOT NULL,
    happened_at timestamp with time zone NOT NULL,
    happened_on date NOT NULL,
    category_id uuid,
    merchant text,
    note text,
    split jsonb,
    CONSTRAINT transaction_revisions_note_check CHECK ((char_length(note) <= 200)),
    CONSTRAINT transaction_revisions_number_check CHECK ((number >= 1)),
    CONSTRAINT transaction_revisions_split_check CHECK ((jsonb_typeof(split) = 'object'::text))
);


--
-- Name: transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.transactions (
    id uuid NOT NULL,
    kind text NOT NULL,
    group_id uuid,
    recorded_by_member_id uuid,
    recorded_at timestamp with time zone NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT transactions_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT transactions_kind_check CHECK ((kind = ANY (ARRAY['expense'::text, 'transfer'::text, 'income'::text, 'loan'::text, 'settlement'::text]))),
    CONSTRAINT transactions_no_group_only_on_transfers_and_income CHECK ((((group_id IS NULL) = (kind = ANY (ARRAY['transfer'::text, 'income'::text]))) AND ((recorded_by_member_id IS NULL) = (kind = ANY (ARRAY['transfer'::text, 'income'::text])))))
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid NOT NULL,
    time_zone text DEFAULT 'Europe/Berlin'::text NOT NULL,
    personal_group_id uuid NOT NULL,
    untracked_money_id uuid NOT NULL,
    default_account_id uuid,
    CONSTRAINT users_default_account_is_not_untracked_money CHECK ((default_account_id <> untracked_money_id)),
    CONSTRAINT users_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT users_time_zone_check CHECK ((time_zone <> ''::text))
);


--
-- Name: account_openings account_openings_account_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_openings
    ADD CONSTRAINT account_openings_account_id_key UNIQUE (account_id);


--
-- Name: account_openings account_openings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_openings
    ADD CONSTRAINT account_openings_pkey PRIMARY KEY (id);


--
-- Name: accounts accounts_id_placeholder_member_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_id_placeholder_member_id_key UNIQUE (id, placeholder_member_id);


--
-- Name: accounts accounts_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_id_user_id_key UNIQUE (id, user_id);


--
-- Name: accounts accounts_one_per_placeholder_member; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_one_per_placeholder_member UNIQUE (placeholder_member_id);


--
-- Name: accounts accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);


--
-- Name: books books_one_per_placeholder_member; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.books
    ADD CONSTRAINT books_one_per_placeholder_member UNIQUE (placeholder_member_id);


--
-- Name: books books_one_per_user; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.books
    ADD CONSTRAINT books_one_per_user UNIQUE (user_id);


--
-- Name: books books_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.books
    ADD CONSTRAINT books_pkey PRIMARY KEY (id);


--
-- Name: categories categories_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_name_key UNIQUE (group_id, name_key);


--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);


--
-- Name: categories categories_sort_order_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_sort_order_key UNIQUE (group_id, sort_order);


--
-- Name: channel_identities channel_identities_channel_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_channel_user_id_key UNIQUE (channel, channel_user_id);


--
-- Name: channel_identities channel_identities_one_per_user_and_channel; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_one_per_user_and_channel UNIQUE (user_id, channel);


--
-- Name: channel_identities channel_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_pkey PRIMARY KEY (id);


--
-- Name: chat_links chat_links_one_chat_per_group; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_links
    ADD CONSTRAINT chat_links_one_chat_per_group PRIMARY KEY (group_id, channel);


--
-- Name: chat_links chat_links_one_group_per_chat; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_links
    ADD CONSTRAINT chat_links_one_group_per_chat UNIQUE (channel, chat_id);


--
-- Name: groups groups_id_personal_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_id_personal_user_id_key UNIQUE (id, personal_user_id);


--
-- Name: groups groups_one_personal_group_per_user; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_one_personal_group_per_user UNIQUE (personal_user_id);


--
-- Name: groups groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_pkey PRIMARY KEY (id);


--
-- Name: idempotent_responses idempotent_responses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idempotent_responses
    ADD CONSTRAINT idempotent_responses_pkey PRIMARY KEY (channel, idempotency_key);


--
-- Name: invite_codes invite_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_codes
    ADD CONSTRAINT invite_codes_pkey PRIMARY KEY (code);


--
-- Name: ledger_accounts ledger_accounts_account_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_account_id_key UNIQUE (account_id);


--
-- Name: ledger_accounts ledger_accounts_category_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_category_id_key UNIQUE (book_id, category_id);


--
-- Name: ledger_accounts ledger_accounts_one_per_other_member_and_kind; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_one_per_other_member_and_kind UNIQUE (book_id, other_member_id, kind);


--
-- Name: ledger_accounts ledger_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_pkey PRIMARY KEY (id);


--
-- Name: link_codes link_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.link_codes
    ADD CONSTRAINT link_codes_pkey PRIMARY KEY (code);


--
-- Name: members members_one_per_user_and_group; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_one_per_user_and_group UNIQUE (group_id, user_id);


--
-- Name: members members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_pkey PRIMARY KEY (id);


--
-- Name: notice_acceptances notice_acceptances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notice_acceptances
    ADD CONSTRAINT notice_acceptances_pkey PRIMARY KEY (user_id, version);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: postings postings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_pkey PRIMARY KEY (id);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: transaction_revisions transaction_revisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transaction_revisions
    ADD CONSTRAINT transaction_revisions_pkey PRIMARY KEY (transaction_id, number);


--
-- Name: transactions transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_pkey PRIMARY KEY (id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: accounts_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX accounts_name_key ON public.accounts USING btree (user_id, name_key) WHERE (deleted_at IS NULL);


--
-- Name: channel_identities_username_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX channel_identities_username_key ON public.channel_identities USING btree (channel, lower(username));


--
-- Name: idempotent_responses_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idempotent_responses_created_at_idx ON public.idempotent_responses USING btree (created_at);


--
-- Name: invite_codes_one_active_per_group; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invite_codes_one_active_per_group ON public.invite_codes USING btree (group_id) WHERE (revoked_at IS NULL);


--
-- Name: ledger_accounts_one_of_each_kind_per_book; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ledger_accounts_one_of_each_kind_per_book ON public.ledger_accounts USING btree (book_id, kind) WHERE (kind = ANY (ARRAY['opening_balance'::text, 'income'::text, 'correction'::text]));


--
-- Name: link_codes_one_open_per_group; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX link_codes_one_open_per_group ON public.link_codes USING btree (group_id) WHERE ((used_at IS NULL) AND (cancelled_at IS NULL));


--
-- Name: members_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX members_name_key ON public.members USING btree (group_id, name_key) WHERE (left_at IS NULL);


--
-- Name: notifications_acked_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_acked_at_idx ON public.notifications USING btree (acked_at) WHERE (acked_at IS NOT NULL);


--
-- Name: notifications_not_acked_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_not_acked_idx ON public.notifications USING btree (channel, id) WHERE (acked_at IS NULL);


--
-- Name: postings_account_opening_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX postings_account_opening_id_idx ON public.postings USING btree (account_opening_id);


--
-- Name: postings_ledger_account_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX postings_ledger_account_id_idx ON public.postings USING btree (ledger_account_id);


--
-- Name: postings_revision_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX postings_revision_idx ON public.postings USING btree (transaction_id, revision_number);


--
-- Name: transaction_revisions_happened_on_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX transaction_revisions_happened_on_idx ON public.transaction_revisions USING btree (happened_on);


--
-- Name: postings postings_sum_to_zero_per_book; Type: TRIGGER; Schema: public; Owner: -
--

CREATE CONSTRAINT TRIGGER postings_sum_to_zero_per_book AFTER INSERT ON public.postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.postings_sum_to_zero_per_book();


--
-- Name: account_openings account_openings_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account_openings
    ADD CONSTRAINT account_openings_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.accounts(id);


--
-- Name: accounts accounts_placeholder_member_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_placeholder_member_id_fkey FOREIGN KEY (placeholder_member_id) REFERENCES public.members(id);


--
-- Name: accounts accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: books books_placeholder_member_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.books
    ADD CONSTRAINT books_placeholder_member_id_fkey FOREIGN KEY (placeholder_member_id) REFERENCES public.members(id);


--
-- Name: books books_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.books
    ADD CONSTRAINT books_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: categories categories_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


--
-- Name: channel_identities channel_identities_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.channel_identities
    ADD CONSTRAINT channel_identities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: chat_links chat_links_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_links
    ADD CONSTRAINT chat_links_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


--
-- Name: groups groups_owner_is_a_member; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_owner_is_a_member FOREIGN KEY (id, owner_user_id) REFERENCES public.members(group_id, user_id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: groups groups_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES public.users(id);


--
-- Name: groups groups_personal_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.groups
    ADD CONSTRAINT groups_personal_user_id_fkey FOREIGN KEY (personal_user_id) REFERENCES public.users(id);


--
-- Name: invite_codes invite_codes_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_codes
    ADD CONSTRAINT invite_codes_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


--
-- Name: ledger_accounts ledger_accounts_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.accounts(id);


--
-- Name: ledger_accounts ledger_accounts_book_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_book_id_fkey FOREIGN KEY (book_id) REFERENCES public.books(id);


--
-- Name: ledger_accounts ledger_accounts_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id);


--
-- Name: ledger_accounts ledger_accounts_other_member_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ledger_accounts
    ADD CONSTRAINT ledger_accounts_other_member_id_fkey FOREIGN KEY (other_member_id) REFERENCES public.members(id);


--
-- Name: link_codes link_codes_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.link_codes
    ADD CONSTRAINT link_codes_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


--
-- Name: members members_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


--
-- Name: members members_untracked_money_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_untracked_money_fkey FOREIGN KEY (untracked_money_id, id) REFERENCES public.accounts(id, placeholder_member_id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: members members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: notice_acceptances notice_acceptances_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notice_acceptances
    ADD CONSTRAINT notice_acceptances_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: notifications notifications_recipient_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_recipient_group_id_fkey FOREIGN KEY (recipient_group_id) REFERENCES public.groups(id);


--
-- Name: notifications notifications_recipient_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_recipient_user_id_fkey FOREIGN KEY (recipient_user_id) REFERENCES public.users(id);


--
-- Name: postings postings_account_opening_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_account_opening_id_fkey FOREIGN KEY (account_opening_id) REFERENCES public.account_openings(id);


--
-- Name: postings postings_ledger_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_ledger_account_id_fkey FOREIGN KEY (ledger_account_id) REFERENCES public.ledger_accounts(id);


--
-- Name: postings postings_revision_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.postings
    ADD CONSTRAINT postings_revision_fkey FOREIGN KEY (transaction_id, revision_number) REFERENCES public.transaction_revisions(transaction_id, number);


--
-- Name: transaction_revisions transaction_revisions_author_member_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transaction_revisions
    ADD CONSTRAINT transaction_revisions_author_member_id_fkey FOREIGN KEY (author_member_id) REFERENCES public.members(id);


--
-- Name: transaction_revisions transaction_revisions_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transaction_revisions
    ADD CONSTRAINT transaction_revisions_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id);


--
-- Name: transaction_revisions transaction_revisions_transaction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transaction_revisions
    ADD CONSTRAINT transaction_revisions_transaction_id_fkey FOREIGN KEY (transaction_id) REFERENCES public.transactions(id);


--
-- Name: transactions transactions_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


--
-- Name: transactions transactions_recorded_by_member_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_recorded_by_member_id_fkey FOREIGN KEY (recorded_by_member_id) REFERENCES public.members(id);


--
-- Name: users users_default_account_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_default_account_fkey FOREIGN KEY (default_account_id, id) REFERENCES public.accounts(id, user_id);


--
-- Name: users users_personal_group_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_personal_group_fkey FOREIGN KEY (personal_group_id, id) REFERENCES public.groups(id, personal_user_id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: users users_untracked_money_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_untracked_money_fkey FOREIGN KEY (untracked_money_id, id) REFERENCES public.accounts(id, user_id) DEFERRABLE INITIALLY DEFERRED;


--
-- PostgreSQL database dump complete
--

\unrestrict dbmate


--
-- Dbmate schema migrations
--

INSERT INTO public.schema_migrations (version) VALUES
    ('20261215120000'),
    ('20261224120000'),
    ('20261225120000'),
    ('20261225130000'),
    ('20261225140000'),
    ('20261227120000'),
    ('20261227130000'),
    ('20261227140000'),
    ('20261227150000'),
    ('20261227160000'),
    ('20261227170000'),
    ('20261227180000'),
    ('20261227190000'),
    ('20261227200000'),
    ('20261227210000'),
    ('20261229130000'),
    ('20261229150000'),
    ('20261229170000'),
    ('20261229190000'),
    ('20261229210000');
