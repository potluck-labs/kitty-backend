#!/usr/bin/env bash
# Deploys one backend version on the Kitty server (ADRs 0006 and 0013). The deploy workflow copies
# this directory into the deploy user's ~/kitty-backend, with the secrets in secrets/, and runs:
#
#   kitty-backend/deploy.sh VERSION POSTGRES_DATA_DIR DUMPS_DIR
#
# Every failed step stops the deploy. Until the last step, the old backend keeps running.
#
# No copy of the database ever goes on the root disk (ADR 0010): the dump goes into DUMPS_DIR on
# the LUKS volume or nowhere. kitty-ops' setup makes that directory, and it doesn't exist while
# the volume is locked. This script never creates it and never writes a dump anywhere else.

set -euo pipefail

die() {
  echo "deploy: $*" >&2
  exit 1
}

step() {
  echo "==> $*"
}

[[ $# -eq 3 ]] || die "usage: deploy.sh VERSION POSTGRES_DATA_DIR DUMPS_DIR"
version=$1 postgres_data_dir=$2 dumps_dir=$3
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "the version must look like 1.2.3: $version"
for dir in "$postgres_data_dir" "$dumps_dir"; do
  [[ $dir == /* ]] || die "the path must be absolute: $dir"
done

# require_on_volume DIR: fails unless DIR is a directory, not a symlink, on another filesystem
# than /. While the volume is locked, its directories don't exist, so this fails too.
require_on_volume() {
  local dir=$1
  [[ -d $dir && ! -L $dir ]] ||
    die "$dir is missing. Is the LUKS volume unlocked and mounted? (docs/deploy.md)"
  [[ $(stat -c %d -- "$dir") != "$(stat -c %d -- /)" ]] ||
    die "$dir is on the root disk, not on the LUKS volume"
}

cd -- "$(dirname -- "$0")"

step "Checking that the Postgres data and the dumps are on the LUKS volume"
require_on_volume "$dumps_dir"
# Docker makes the data directory on the first deploy, so check its parent until then.
if [[ -e $postgres_data_dir || -L $postgres_data_dir ]]; then
  require_on_volume "$postgres_data_dir"
else
  require_on_volume "$(dirname -- "$postgres_data_dir")"
fi

# Compose's settings for this run. They override .env, which still names the running version.
KITTY_BACKEND_VERSION=$version
KITTY_POSTGRES_DATA_DIR=$postgres_data_dir
KITTY_DEPLOY_UID=$(id -u)
KITTY_DEPLOY_GID=$(id -g)
export KITTY_BACKEND_VERSION KITTY_POSTGRES_DATA_DIR KITTY_DEPLOY_UID KITTY_DEPLOY_GID

step "Pulling ghcr.io/potluck-labs/kitty-backend:$version"
docker compose pull --quiet postgres backend

step "Starting Postgres, or leaving it running"
docker compose up --detach --wait postgres

step "Dumping the database into $dumps_dir"
umask 077
dump="$dumps_dir/kitty-$(date -u +%Y%m%dT%H%M%SZ)-before-$version.dump"
# noclobber: never overwrite an earlier dump.
set -o noclobber
if ! docker compose exec -T postgres pg_dump --username=kitty_owner --dbname=kitty \
  --format=custom >"$dump"; then
  rm -f -- "$dump"
  die "pg_dump failed, so nothing was migrated"
fi
set +o noclobber
echo "$dump: $(stat -c %s -- "$dump") bytes"

step "Setting the database passwords from the secrets"
# Postgres sets kitty_owner's password only when it starts on an empty data directory, and the
# first migration makes kitty_app with none, so a new or rotated password reaches the database
# here. The passwords never appear in a command line. Postgres logs no statement with them, even
# a failed one. psql logs in over the local socket, which the image trusts.
docker compose exec -T postgres psql --quiet --no-psqlrc --set=ON_ERROR_STOP=1 \
  --username=kitty_owner --dbname=kitty <<'SQL'
SET log_min_error_statement = panic;
SET log_statement = none;
\set owner_password `cat /run/secrets/postgres_owner_password`
\set app_password `cat /run/secrets/postgres_app_password`
ALTER ROLE kitty_owner PASSWORD :'owner_password';
-- The first migration makes kitty_app only when it is missing (local ADR 0001).
SELECT 'CREATE ROLE kitty_app LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kitty_app') \gexec
ALTER ROLE kitty_app PASSWORD :'app_password';
SQL

step "Migrating with $version"
docker compose run --rm migrate

step "Starting the backend and waiting until it is healthy"
# Recreated even when only a secret changed, which Compose can't see: a rotated password must
# reach the backend. Postgres keeps running.
docker compose up --detach --wait --no-deps --force-recreate backend

# Compose reads .env from this directory, so `docker compose ps` works here by hand. It is written
# last, so after a failed deploy it still names the version that runs.
cat >|.env <<EOF
KITTY_BACKEND_VERSION=$KITTY_BACKEND_VERSION
KITTY_POSTGRES_DATA_DIR=$KITTY_POSTGRES_DATA_DIR
KITTY_DEPLOY_UID=$KITTY_DEPLOY_UID
KITTY_DEPLOY_GID=$KITTY_DEPLOY_GID
EOF

echo "Deployed $version."
