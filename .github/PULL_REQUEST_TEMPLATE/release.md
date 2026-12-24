<!--
The release PR, from develop into main. Merging it releases the backend, and deploys it once the
repository variable KITTY_DEPLOY_ENABLED is true (docs/deploy.md).
Open it with: https://github.com/potluck-labs/kitty-backend/compare/main...develop?template=release.md&expand=1
-->

## Release vX.Y.Z

<!-- What changes for Users, and any migration this release runs. -->

## Images

- Backend: `ghcr.io/potluck-labs/kitty-backend:<develop commit SHA>`
- Bot: `ghcr.io/potluck-labs/kitty-telegram-bot:<develop commit SHA>`

## Checklist

- [ ] `package.json` on develop sets the new version X.Y.Z. The tag `vX.Y.Z` must not exist yet.
- [ ] Smoke checklist run with the test bot against these two images
      ([kitty-ops `docs/smoke-checklist.md`](https://github.com/potluck-labs/kitty-ops/blob/main/docs/smoke-checklist.md)).
- [ ] Every migration in this release only adds (expand and contract, ADR 0005), so the previous
      version still runs on the migrated database if we roll back.
