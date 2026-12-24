# syntax=docker/dockerfile:1

# The same dbmate as db/Dockerfile and the `dbmate` devDependency. The deploy's one-off `migrate`
# container runs it from this image (ADR 0013).
FROM amacneil/dbmate:2.39.0@sha256:cf738768465232029c7f74bf0512f8e7d3a50e074ee59dcdc36843b5916b46a4 AS dbmate

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Node 25 and later ship without Corepack, so pnpm comes from npm, at the version in package.json.
RUN npm install --global "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"

FROM base AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

FROM base AS production-dependencies
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
LABEL org.opencontainers.image.source="https://github.com/potluck-labs/kitty-backend"
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# The backend reads Kitty-API-Version from its copy of the contract at startup.
COPY contracts/channel-api.yaml ./contracts/channel-api.yaml
# The privacy notice versions, which GET /v1/privacy-notice serves.
COPY privacy-notices ./privacy-notices
# For `docker compose run --rm migrate` (deploy/compose.yaml). The backend never migrates.
COPY --from=dbmate /usr/local/bin/dbmate /usr/local/bin/dbmate
COPY db/migrations ./db/migrations
USER node
EXPOSE 3000
# `docker compose up --wait` waits for this during a deploy (ADR 0006).
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/health" || exit 1
CMD ["node", "dist/main.js"]
