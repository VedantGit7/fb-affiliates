# syntax=docker/dockerfile:1.7
#
# Production image for the Events API and platform webhooks (apps/api). Build from the repo root:
#
#   docker build -f apps/api/Dockerfile -t fb-affiliates-api .
#
# Runtime settings (DATABASE_URL, DATA_ENCRYPTION_KEYS, ...) come from the environment.
# Database migrations are applied by the web image's `migrate` target.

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
COPY apps/api/package.json apps/api/
COPY packages/db/package.json packages/db/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/shared/package.json packages/shared/
COPY packages/platforms/package.json packages/platforms/
COPY packages/i18n/package.json packages/i18n/
COPY packages/engine/package.json packages/engine/
COPY packages/ingest/package.json packages/ingest/
COPY packages/mail/package.json packages/mail/
COPY packages/payouts/package.json packages/payouts/
COPY packages/identity/package.json packages/identity/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && pnpm install --frozen-lockfile --filter "@fb/api..."
COPY apps/api apps/api
COPY packages/db packages/db
COPY packages/telemetry packages/telemetry
COPY packages/shared packages/shared
COPY packages/platforms packages/platforms
COPY packages/i18n packages/i18n
COPY packages/engine packages/engine
COPY packages/ingest packages/ingest
COPY packages/mail packages/mail
COPY packages/payouts packages/payouts
COPY packages/identity packages/identity
# `prisma generate` needs a URL value but never connects; not kept in the image
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build pnpm db:generate \
    && pnpm --filter @fb/api build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @fb/api deploy --prod --legacy /out && cp -r apps/api/dist /out/dist

# ---- runner ----
FROM node:${NODE_VERSION}-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production API_PORT=3300
COPY --from=builder --chown=node:node /out/node_modules ./node_modules
COPY --from=builder --chown=node:node /out/package.json ./package.json
COPY --from=builder --chown=node:node /out/dist ./dist
# The commit this image was built from, reported to System health (CI passes it; empty elsewhere).
# Last, so a new commit does not undo the cached layers above.
ARG GIT_SHA=
ENV APP_VERSION=${GIT_SHA}

USER node
EXPOSE 3300
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3300)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
