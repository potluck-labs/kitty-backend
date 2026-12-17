# Migrations log in as kitty_owner, and the schema file is dumped inside a pinned Postgres

ADR 0013 has `kitty_owner` own every table, with only `migrate` logging in as it. The `migrate` container must log in before any migration has run, so `kitty_owner` has to exist before the first migration. So every Postgres we run starts with `kitty_owner` as its first user: production through `POSTGRES_USER`, and the tests and `pnpm db:generate` through the same setting on their container. Migrations always log in as `kitty_owner`, so it owns everything they create without a `SET ROLE` in each one. The first migration still creates `kitty_owner` if it is missing and switches to it with `SET LOCAL ROLE`, so a cluster set up another way also ends with `kitty_owner` owning every table. It creates `kitty_app` with no password. Passwords come from secrets.

dbmate writes `db/schema.sql` with `pg_dump`, whose output depends on its version, and a `pg_dump` older than the server refuses to run. So `db/Dockerfile` builds a Postgres image pinned by digest with the dbmate binary copied in. `pnpm db:generate` and the adapter tests start that image, and dbmate runs inside it, so every laptop and CI writes the same file with nothing installed but Docker. The `dbmate` npm package, at the same version, runs migrations against a local database with `pnpm db:migrate`.

## Considered Options

- A first user such as `postgres` that creates `kitty_owner` in a setup script before the first deploy. It keeps `kitty_owner` from being a superuser, but adds a step outside migrations that every environment must repeat by hand.
- `SET LOCAL ROLE kitty_owner` in every migration, so any superuser may run them. Each migration would carry the same lines, and forgetting them gives a table owned by the wrong role.
- Installing a Postgres client in CI and asking each developer for the same version. Local results would differ from CI whenever the versions do.
- The official dbmate image on its own. Its `pg_dump` comes from Alpine's package and doesn't follow our Postgres version.

## Consequences

- `kitty_owner` is a superuser in production. Only `migrate` logs in as it, and the backend never does.
- Moving to a new Postgres version means changing the digest in `db/Dockerfile` and running `pnpm db:generate`, and production should move at the same time.
- The dbmate version is set in two places, `db/Dockerfile` and `package.json`, and they must match.
