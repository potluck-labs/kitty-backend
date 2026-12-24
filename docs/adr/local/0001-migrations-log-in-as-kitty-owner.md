# Migrations log in as kitty_owner, the first user of every Postgres

ADR 0013 has `kitty_owner` own every table, with only `migrate` logging in as it. The `migrate` container must log in before any migration has run, so `kitty_owner` has to exist before the first migration. So every Postgres we run starts with `kitty_owner` as its first user: production through `POSTGRES_USER`, and the tests and `pnpm db:generate` through the same setting on their container. Migrations always log in as `kitty_owner`, so it owns everything they create without a `SET ROLE` in each one. The first migration still creates `kitty_owner` if it is missing and switches to it with `SET LOCAL ROLE`, so a cluster set up another way also ends with `kitty_owner` owning every table. It creates `kitty_app` with no password. Passwords come from secrets.

## Considered Options

- A first user such as `postgres` that creates `kitty_owner` in a setup script before the first deploy. It keeps `kitty_owner` from being a superuser, but adds a step outside migrations that every environment must repeat by hand.
- `SET LOCAL ROLE kitty_owner` in every migration, so any superuser may run them. Each migration would carry the same lines, and forgetting them gives a table owned by the wrong role.

## Consequences

- `kitty_owner` is a superuser in production. Only `migrate` logs in as it, and the backend never does.
- A developer who runs migrations on their own Postgres must log in as `kitty_owner` too.
