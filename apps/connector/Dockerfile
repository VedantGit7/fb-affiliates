# syntax=docker/dockerfile:1.7
#
# Production image for the connector worker (scheduled platform syncs, pending events, exchange rates). Build from the repo root:
#
#   docker build -f apps/connector/Dockerfile -t fb-affiliates-connector .
#
# Runtime settings (DATABASE_URL, DATA_ENCRYPTION_KEYS, ...) come from the environment.
# Database migrations are applied by the web image's `migrate` target.
# The same image runs the Match-Trader simulator for development: node dist/simulator.mjs

ARG NODE_VERSION=24
ARG PNPM_VERSION=10.34.9

FROM node:${NODE_VERSION}-alpine AS base
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
ENV PNPM_HOME=/pnpm
WORKDIR /app

# ---- builder: install, generate the Prisma client, bundle, then keep production deps only ----
FROM base AS builder
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/connector/package.json apps/connector/
# Its tests import the API app (dev dependency); the manifest is enough for the lockfile
COPY apps/api/package.json apps/api/
COPY packages/db/package.json packages/db/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/ops/package.json packages/ops/
COPY packages/shared/package.json packages/shared/
COPY packages/platforms/package.json packages/platforms/
COPY packages/i18n/package.json packages/i18n/
COPY packages/engine/package.json packages/engine/
COPY packages/ingest/package.json packages/ingest/
COPY packages/stats/package.json packages/stats/
COPY packages/mail/package.json packages/mail/
COPY packages/payouts/package.json packages/payouts/
COPY packages/identity/package.json packages/identity/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && pnpm install --frozen-lockfile --filter "@fb/connector..."
COPY apps/connector apps/connector
COPY packages/db packages/db
COPY packages/telemetry packages/telemetry
COPY packages/ops packages/ops
COPY packages/shared packages/shared
COPY packages/platforms packages/platforms
COPY packages/i18n packages/i18n
COPY packages/engine packages/engine
COPY packages/ingest packages/ingest
COPY packages/mail packages/mail
COPY packages/payouts packages/payouts
COPY packages/identity packages/identity
COPY packages/stats packages/stats
# `prisma generate` needs a URL value but never connects; not kept in the image
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build pnpm db:generate \
    && pnpm --filter @fb/connector build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @fb/connector deploy --prod --legacy /out && cp -r apps/connector/dist /out/dist

# ---- runner ----
FROM node:${NODE_VERSION}-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /out/node_modules ./node_modules
COPY --from=builder --chown=node:node /out/package.json ./package.json
COPY --from=builder --chown=node:node /out/dist ./dist
# The commit this image was built from, reported to System health (CI passes it; empty elsewhere).
# Last, so a new commit does not undo the cached layers above.
ARG GIT_SHA=
ENV APP_VERSION=${GIT_SHA}

USER node
CMD ["node", "dist/worker.mjs"]
