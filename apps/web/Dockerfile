# syntax=docker/dockerfile:1.7
#
# Production image for the web app (admin back office + partner portal).
# Build from the repository root:
#
#   docker build -f apps/web/Dockerfile -t fb-affiliates-web .                 # the app
#   docker build -f apps/web/Dockerfile --target migrate -t fb-affiliates-migrate .  # database migrations
#
# The first admin, from the app image: node apps/web/cli/create-admin.mjs (see the runner stage).
#
# Runtime settings (DATABASE_URL, BETTER_AUTH_SECRET, SMTP_*, ...) come from the
# environment at run time. Nothing secret is baked into the image.

ARG NODE_VERSION=24
ARG PNPM_VERSION=10.34.9

# ---- base: Node + pnpm ----
FROM node:${NODE_VERSION}-alpine AS base
ARG PNPM_VERSION
RUN apk add --no-cache libc6-compat && npm install -g pnpm@${PNPM_VERSION}
ENV PNPM_HOME=/pnpm
WORKDIR /app

# ---- deps: install with only the manifests, so this layer is cached until they change ----
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
COPY apps/tracker/package.json apps/tracker/
COPY apps/api/package.json apps/api/
COPY apps/connector/package.json apps/connector/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/platforms/package.json packages/platforms/
COPY packages/i18n/package.json packages/i18n/
COPY packages/engine/package.json packages/engine/
COPY packages/ingest/package.json packages/ingest/
COPY packages/stats/package.json packages/stats/
COPY packages/mail/package.json packages/mail/
COPY packages/payouts/package.json packages/payouts/
COPY packages/identity/package.json packages/identity/
COPY packages/ops/package.json packages/ops/
COPY packages/ui/package.json packages/ui/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/ai/package.json packages/ai/
COPY packages/api-contract/package.json packages/api-contract/
COPY packages/sdk/package.json packages/sdk/
COPY packages/mcp/package.json packages/mcp/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && pnpm install --frozen-lockfile

# ---- builder: generate the Prisma client and build Next.js (standalone output) ----
FROM deps AS builder
COPY . .
# Public addresses are empty by default, so one image serves every environment (staging, then
# the same image in production): the app reads BETTER_AUTH_URL, TRACKER_URL and API_URL when it
# runs. Set these only for a build meant for a single address.
ARG NEXT_PUBLIC_APP_URL=
ARG NEXT_PUBLIC_TRACKER_URL=
ARG NEXT_PUBLIC_API_URL=
ENV NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL} NEXT_PUBLIC_TRACKER_URL=${NEXT_PUBLIC_TRACKER_URL} \
    NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_TELEMETRY_DISABLED=1
# Build-time placeholder only: `prisma generate` needs a URL value but never connects.
# It is set for this step alone and is not kept in the image. (The auth secret needs no
# placeholder: lib/auth.ts handles the build phase itself.) Next's type check needs more than
# Node's default heap (about 2 GB); the build machine needs about 4 GB free for it.
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build NODE_OPTIONS=--max-old-space-size=4096 \
    sh -c 'pnpm db:generate && pnpm --filter @fb/web build && pnpm --filter @fb/web build:cli'

# ---- migrate: one-shot job that applies database migrations ----
#   docker run --rm -e DATABASE_URL=... fb-affiliates-migrate
FROM base AS migrate
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/db/package.json packages/db/
# Only the database package's dependencies (Prisma CLI and client), not the whole app
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && pnpm install --frozen-lockfile --filter @fb/db
COPY packages/db/schema.prisma packages/db/prisma.config.ts packages/db/
COPY packages/db/migrations packages/db/migrations
WORKDIR /app/packages/db
USER node
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# ---- runner: the small production image ----
FROM node:${NODE_VERSION}-alpine AS runner
RUN apk add --no-cache libc6-compat
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S -g 1001 nodejs && adduser -S -u 1001 -G nodejs nextjs
# Uploaded files, kept on volumes in production (a new volume takes the folder's owner):
# partners' compliance documents (encrypted) and creatives. The app's own folder is not
# writable by the app user, so the defaults point here.
RUN mkdir -p /data/documents /data/creatives && chown nextjs:nodejs /data/documents /data/creatives
ENV DOCUMENT_STORAGE_DIR=/data/documents CREATIVE_STORAGE_DIR=/data/creatives

# Standalone output keeps the monorepo layout: the server lives in apps/web/server.js
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
# Command-line tools, one self-contained file each (scripts/build-cli.mjs). The first admin:
#   docker run --rm -e DATABASE_URL=... -e BETTER_AUTH_SECRET=... -e SMTP_HOST=... <image> #     node apps/web/cli/create-admin.mjs --email admin@example.com --name "Jane Doe"
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/dist-cli ./apps/web/cli

# The commit this image was built from, shown on System health (CI passes it; empty elsewhere).
# Last, so a new commit does not undo the cached layers above.
ARG GIT_SHA=
ENV APP_VERSION=${GIT_SHA}

USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]
