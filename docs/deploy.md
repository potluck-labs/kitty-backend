# Deploying the backend

Every merge to `main` releases and deploys the backend with no manual step (ADR 0006). Until production day, it releases without deploying: see [Before production day](#before-production-day).

1. `release.yml` reads the version from `package.json`, pushes the image to GHCR as `ghcr.io/potluck-labs/kitty-backend:X.Y.Z` and `:<commit SHA>`, and tags the commit `vX.Y.Z`.
2. It calls `deploy.yml`, "Deploy version", which logs in to the server over SSH as `deploy`, with the server's host key pinned. It copies `deploy/compose.yaml`, `deploy/deploy.sh` and the secrets into `~/kitty-backend`, then runs `deploy.sh`:
   1. checks that the Postgres data and `dumps` directories are on the LUKS volume, not the root disk,
   2. pulls the image and starts Postgres if it isn't running,
   3. takes a `pg_dump` into `dumps`. If the volume is locked or unmounted, `dumps` doesn't exist, and the deploy stops with nothing written (ADR 0010),
   4. sets `kitty_owner`'s password from the secrets (local ADR 0005),
   5. runs `docker compose run --rm migrate` with the new image. If it fails, the deploy stops and the old backend keeps running,
   6. sets `kitty_app`'s password from the secrets,
   7. recreates the backend and waits until `GET /health` passes.

A failed step fails the workflow.

Open a release PR with the release template: `https://github.com/potluck-labs/kitty-backend/compare/main...develop?template=release.md&expand=1`.

## Before production day

There is no server until production day (kitty-ops#9), so for now a merge to `main` departs from ADR 0006: it does not deploy. Step 2 runs only when the repository variable `KITTY_DEPLOY_ENABLED` is `true`. While it is unset, a merge to `main` still pushes the image and the tag, then skips the deploy. The workflow passes and says in its run summary that nothing was deployed.

On production day, once the `production` environment holds every secret and setting below:

1. Set `KITTY_DEPLOY_ENABLED` to `true` under Settings → Secrets and variables → Actions → Variables, at the repository level. The release workflow reads it before any job enters the `production` environment, so an environment variable would not count.
2. Run **Deploy version** with the latest released version for the first deploy.

## Roll back

Actions → **Deploy version** → Run workflow, with the version to go back to, such as `1.3.0`. It deploys that tag the same way, dump included, with that tag's `deploy/` files. So it can only go back to a version released with this pipeline. It never rolls back a migration: the older `migrate` finds nothing new to apply, and the older backend runs on the newer schema because migrations only add (ADR 0005). The pre-migration dumps in `dumps` are for emergencies only. kitty-ops deletes those older than 30 days.

## Secrets

All live in the repo's `production` GitHub environment. None has a value in the repo. The deploy writes each one into `~/kitty-backend/secrets/` on the server, in files only `deploy` can read, and Compose mounts them into the containers.

| Name | Use | Rotate |
| --- | --- | --- |
| `DEPLOY_HOST` | The server's address, for SSH. | Change it when the server moves, together with `DEPLOY_HOST_KEY`. |
| `DEPLOY_HOST_KEY` | The server's SSH host key, the only one the deploy accepts: the contents of `/etc/ssh/ssh_host_ed25519_key.pub`, such as `ssh-ed25519 AAAA…`. Read it on the server's console, not with `ssh-keyscan`. A changed key stops the deploy. | After the server's host keys change, read the new one on the console and set it here. |
| `DEPLOY_SSH_KEY` | The private key the deploy logs in with as `deploy`. An ed25519 key with no passphrase, used for nothing else. | Make a new key pair, put the public key on the `deploy` line of kitty-ops' `setup.conf` and run `setup.sh`, set the private key here, run **Deploy version** with the running version, then remove the old public key. |
| `POSTGRES_OWNER_PASSWORD` | `kitty_owner`'s password. Only `migrate` logs in with it (local ADR 0001). The deploy's dump and kitty-ops' backups log in over the local socket with no password (local ADR 0005). | Set a new random value, such as `openssl rand -base64 32`, and run **Deploy version** with the running version. The deploy sets it in Postgres before migrating. If that deploy fails, fix it and deploy again before anything restarts the backend. |
| `POSTGRES_APP_PASSWORD` | `kitty_app`'s password, which the backend logs in with. | As for `POSTGRES_OWNER_PASSWORD`. The backend restarts with the new password at the end of the deploy, and requests fail for those few seconds. |
| `TELEGRAM_CHANNEL_API_KEY` | The key the Telegram bot sends to the backend. At least 32 characters. The bot repo holds the same value. | Set the new key here and in the bot's `production` environment, run **Deploy version** with the running backend version, then redeploy the bot. The bot's requests fail until it has the new key. |
| `SENTRY_DSN` | Where the backend reports errors. It must be on Sentry's EU region, `ingest.de.sentry.io`. Optional: with none, nothing goes to Sentry. | Make a new client key in Sentry, set it here, run **Deploy version** with the running version, then revoke the old key. |

The secrets files sit on the server's root disk, not on the LUKS volume. A snapshot of the root disk would hold them, but the database passwords alone don't open the encrypted data. Postgres and the backend publish no port, so the passwords and the API key can only be used from inside the server.

## Settings

Variables, not secrets, in the `production` environment:

| Name | Value |
| --- | --- |
| `KITTY_POSTGRES_DATA_DIR` | Postgres' data directory, bind-mounted, on the LUKS volume: `/srv/kitty-data/postgres`. Never a named Docker volume, which would live on the root disk. |
| `KITTY_DUMPS_DIR` | Where the deploy writes its `pg_dump`: `/srv/kitty-data/dumps`, which kitty-ops' `setup.sh` makes. |

## On the server

```text
~deploy/kitty-backend/     # 0700 deploy
├── compose.yaml           # Compose project kitty-backend
├── deploy.sh
├── .env                   # the running version and the paths, written after a deploy succeeds
└── secrets/               # 0600 deploy, one file per secret
```

`docker compose ps` in `~/kitty-backend` shows the stack. kitty-ops' backup and alive jobs need `KITTY_BACKEND_PROJECT=kitty-backend` in their `kitty-jobs.env`. They find Postgres as the service `postgres`, with `kitty_owner` as its superuser.

The GHCR package `ghcr.io/potluck-labs/kitty-backend` must be public, so the server pulls with no login. Set it once in the package's settings.

## Check the pipeline on the server

Run these once production day (kitty-ops#9) has set up the server and the secrets, and again before Launch (kitty-ops#15):

- A merge to `main` pushes both image tags, creates the git tag, writes a dump into `dumps`, runs the migrations and starts a healthy backend.
- A release with a migration that fails leaves the old backend running and fails the workflow.
- With the volume unmounted, the dump step fails, writes no file anywhere, and stops the deploy.
- **Deploy version** deploys an older tag.
- A wrong `DEPLOY_HOST_KEY` stops the deploy.
- `ls -la ~deploy/kitty-backend/secrets` shows every file as `-rw------- deploy`.
