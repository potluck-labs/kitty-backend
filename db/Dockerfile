# Postgres with dbmate inside, for the adapter tests and for `pnpm db:generate`.
#
# dbmate writes db/schema.sql with pg_dump, and pg_dump's output depends on its version. Running
# dbmate inside this pinned Postgres means every laptop and CI write the same file, whatever
# Postgres client they have installed (local ADR 0002).
#
# The dbmate version must match the `dbmate` devDependency in package.json, which runs
# migrations against a local database, and the dbmate in the backend's Dockerfile, which runs
# them in production.
FROM amacneil/dbmate:2.39.0@sha256:cf738768465232029c7f74bf0512f8e7d3a50e074ee59dcdc36843b5916b46a4 AS dbmate

FROM postgres:18.7-alpine@sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58
COPY --from=dbmate /usr/local/bin/dbmate /usr/local/bin/dbmate
