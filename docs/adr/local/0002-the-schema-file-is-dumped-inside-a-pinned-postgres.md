# The schema file is dumped inside a pinned Postgres

dbmate writes `db/schema.sql` with `pg_dump`, whose output depends on its version, and a `pg_dump` older than the server refuses to run. CI fails when the committed file differs from a fresh run (ADR 0013), so every machine must write the same file. So `db/Dockerfile` builds a Postgres image pinned by digest with the dbmate binary copied in. `pnpm db:generate` and the adapter tests start that image, and dbmate runs inside it, so every laptop and CI writes the same file with nothing installed but Docker. The `dbmate` npm package, at the same version, runs migrations against a local database with `pnpm db:migrate`.

## Considered Options

- Installing a Postgres client in CI and asking each developer for the same version. Local results would differ from CI whenever the versions do.
- The official dbmate image on its own. Its `pg_dump` comes from Alpine's package and doesn't follow our Postgres version.

## Consequences

- Moving to a new Postgres version means changing the digest in `db/Dockerfile` and running `pnpm db:generate`, and production should move at the same time.
- The dbmate version is set in three places, `db/Dockerfile`, the backend's `Dockerfile` and `package.json`, and they must match.
