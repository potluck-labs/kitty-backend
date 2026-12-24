# The deploy sets the database passwords over Postgres' local socket

Postgres sets `kitty_owner`'s password only when it starts on an empty data directory, and the first migration creates `kitty_app` with no password (local ADR 0001). So on every deploy, `deploy/deploy.sh` sets both passwords from the secrets: `kitty_owner`'s before `migrate`, which logs in with it, and `kitty_app`'s after `migrate`, which creates the role on a new database. Rotating a password is then a change to the secret and a redeploy of the running version. A failed migration leaves the running backend's password alone.

The deploy runs `psql` and its pre-migration `pg_dump` with `docker compose exec` in the Postgres container. They log in as `kitty_owner` over the local socket, which the official image trusts, so no password is used. kitty-ops' backups log in the same way. ADR 0013 says only `migrate` logs in as `kitty_owner`. That still holds for logins with a password over the network, and the backend never logs in as `kitty_owner`. Raise the wording in `kitty` if ADR 0013 should say so.

## Considered Options

- An init script in `docker-entrypoint-initdb.d` that creates `kitty_app` with its password. It runs only on an empty data directory, so a rotation would need a manual `ALTER ROLE` on the server.
- Creating `kitty_app` before `migrate` when it is missing. It repeats the first migration's guard, the step outside migrations that local ADR 0001 rejected.

## Consequences

- A deploy that rotates `POSTGRES_APP_PASSWORD` and then fails leaves the new password in the secret files while Postgres still has the old one. If the backend restarts before a deploy succeeds, it can't log in. Fix the failure and deploy again.
- Postgres logs no statement that holds a password: the step sets `log_min_error_statement` to `panic` and `log_statement` to `none` for its session.
