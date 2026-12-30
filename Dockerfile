FROM docker.io/oven/bun:1.5.0 AS bun

FROM docker.io/library/node:26-trixie-slim AS console
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
COPY console/package.json console/package.json
RUN bun install --frozen-lockfile --ignore-scripts

COPY console/ console/
RUN bun run console:build

FROM docker.io/library/rust:1-slim-trixie AS backend
RUN apt-get update && apt-get install --no-install-recommends -y \
    libssl-dev pkg-config build-essential && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY signer/ signer/
COPY backend/ backend/
ARG CARGO_BUILD_JOBS=4
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=better-apiv3-target,target=/app/target,sharing=locked \
    cargo build --release --locked -j "$CARGO_BUILD_JOBS" -p apiv3 \
        --bin apiv3-web --bin apiv3-worker --bin apiv3ctl \
    && install -Dt /out target/release/apiv3-web target/release/apiv3-worker target/release/apiv3ctl

FROM docker.io/library/postgres:18-trixie AS pg
RUN cp -L /usr/lib/*/libpq.so.5 /tmp/libpq.so.5

FROM docker.io/library/debian:trixie-slim AS runtime
RUN apt-get update && apt-get install --no-install-recommends -y \
    bsdiff ca-certificates createrepo-c curl dpkg gpg gpg-agent gpgv libpq5 \
    liblz4-1 libzstd1 openssl rpm xz-utils && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 apiv3 \
    && useradd -u 10001 -g apiv3 --create-home --shell /usr/sbin/nologin apiv3 \
    && install -d -o apiv3 -g apiv3 /var/lib/apiv3 /var/lib/apiv3/objects /var/lib/apiv3/scratch /var/backups/apiv3

COPY --from=pg /tmp/libpq.so.5 /usr/local/lib/
COPY --from=pg /usr/lib/postgresql/18/bin/pg_dump /usr/lib/postgresql/18/bin/pg_restore /usr/local/bin/
RUN ldconfig && pg_dump --version && pg_restore --version \
    && command -v rpmkeys && command -v createrepo_c && command -v bspatch \
    && curl --version | grep -w sftp

WORKDIR /app
ENV HOME=/home/apiv3 APIV3_CONFIG=/etc/apiv3/default.yaml
COPY infra/runtime/ /etc/apiv3/
COPY --from=backend /out/ /usr/local/bin/
COPY --from=console /app/console/dist/ /app/console/dist/

USER 10001:10001
RUN apiv3ctl check
EXPOSE 3400
CMD ["apiv3-web"]
