FROM docker.io/oven/bun:1.4.5 AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM deps AS prod-deps
WORKDIR /prod
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM deps AS setup
COPY . .

FROM setup AS builder
# Build-time placeholders; runtime values are injected by the deployment.
ENV NODE_ENV=production \
    APP_ORIGIN=http://localhost:3000 \
    BETTER_AUTH_URL=http://localhost:3000 \
    BETTER_AUTH_SECRET=build-only-secret-value-32-bytes-long \
    DATABASE_URL=postgres://build:build@127.0.0.1:5432/build \
    GITHUB_CLIENT_ID=build-only-client-id \
    GITHUB_CLIENT_SECRET=build-only-client-secret \
    NEXT_TELEMETRY_DISABLED=1
RUN bun run build && rm -rf .next/cache

FROM docker.io/library/node:24-trixie-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV TMPDIR=/var/tmp/apiv3
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates sqv \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /var/tmp/apiv3
COPY --from=prod-deps --chown=node:node /prod/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --chown=node:node package.json next.config.ts ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/v3/health').then((r)=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", ".next/web.mjs"]
