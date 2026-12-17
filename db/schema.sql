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

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.accounts (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    name_key text NOT NULL,
    closed_at timestamp with time zone,
    deleted_at timestamp with time zone,
    CONSTRAINT accounts_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT accounts_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 64))),
    CONSTRAINT accounts_name_key_check CHECK ((name_key <> ''::text))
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
-- Name: members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.members (
    id uuid NOT NULL,
    group_id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    name_key text NOT NULL,
    left_at timestamp with time zone,
    CONSTRAINT members_id_check CHECK ((uuid_extract_version(id) = 7)),
    CONSTRAINT members_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 64))),
    CONSTRAINT members_name_key_check CHECK ((name_key <> ''::text))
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
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying NOT NULL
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
-- Name: accounts accounts_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_id_user_id_key UNIQUE (id, user_id);


--
-- Name: accounts accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);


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
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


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
-- Name: members_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX members_name_key ON public.members USING btree (group_id, name_key) WHERE (left_at IS NULL);


--
-- Name: accounts accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts
    ADD CONSTRAINT accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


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
-- Name: members members_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.members
    ADD CONSTRAINT members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.groups(id);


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
    ('20261215120000');
