# syntax=docker/dockerfile:1.7
#
# Production image for the click tracker (tracking links, site script). Build from the repo root:
#
#   docker build -f apps/tracker/Dockerfile -t fb-affiliates-tracker .
#
# Runtime settings (DATABASE_URL, IP_HASH_SECRET, TRACKER_*, TRUSTED_*) come from the environment.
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
COPY apps/tracker/package.json apps/tracker/
COPY packages/db/package.json packages/db/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/shared/package.json packages/shared/
COPY packages/platforms/package.json packages/platforms/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && pnpm install --frozen-lockfile --filter "@fb/tracker..."
COPY apps/tracker apps/tracker
COPY packages/db packages/db
COPY packages/telemetry packages/telemetry
COPY packages/shared packages/shared
COPY packages/platforms packages/platforms
# `prisma generate` needs a URL value but never connects; not kept in the image
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build pnpm db:generate \
    && pnpm --filter @fb/tracker build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @fb/tracker deploy --prod --legacy /out && cp -r apps/tracker/dist /out/dist

# ---- runner ----
FROM node:${NODE_VERSION}-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production TRACKER_PORT=3200
COPY --from=builder --chown=node:node /out/node_modules ./node_modules
COPY --from=builder --chown=node:node /out/package.json ./package.json
COPY --from=builder --chown=node:node /out/dist ./dist
# The commit this image was built from, reported to System health (CI passes it; empty elsewhere).
# Last, so a new commit does not undo the cached layers above.
ARG GIT_SHA=
ENV APP_VERSION=${GIT_SHA}

USER node
EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.TRACKER_PORT||3200)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
