FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS web
WORKDIR /build
RUN npm install -g pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web ./web
COPY src/storage/app_recipes.json ./src/storage/
COPY docs ./docs
COPY README.md ./
COPY public ./public
COPY tsconfig.json vite.config.ts index.html ./
RUN pnpm build

FROM rust:1-alpine@sha256:1906bb6dd3d6de828a5b0707f06fb35c1f1de4e79c3bceb0193df54e7caa6d32 AS server
WORKDIR /build
RUN apk add --no-cache musl-dev
COPY Cargo.toml Cargo.lock build.rs ./
COPY src ./src
COPY scripts/connectors.py ./scripts/
COPY --from=web /build/dist ./dist
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/build/target,sharing=locked \
    cargo build --locked --release --features bundle && cp target/release/zentauri /build/zentauri

FROM docker:29-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439
RUN apk add --no-cache ca-certificates curl python3 git openssh-client openldap-clients kubectl helm && ldapsearch -VV && kubectl version --client && helm version && docker compose version && docker buildx version
RUN apk add --no-cache restic rclone iputils-ping py3-fido2
RUN apk add --no-cache nginx openssl iproute2 libqrencode-tools py3-zeroconf
COPY ops/backend.conf ops/local.conf /etc/nginx/
COPY ops/home/*.py /app/
COPY scripts/data6.py scripts/data6_migration.py scripts/infra6.py scripts/runtime6.py scripts/players.py scripts/portal.py scripts/control.py scripts/resilience.py scripts/passkeys.py scripts/directory.py scripts/upgrade_lab.py scripts/archives.py scripts/operations.py scripts/inspector.py scripts/controller_update.py scripts/agent_link.py scripts/backup.py scripts/config_backup.py scripts/recovery.py scripts/recovery_data.py /usr/local/lib/zentauri/
COPY --from=server /build/zentauri /usr/local/bin/zentauri
ENV ZENTAURI_BIND=0.0.0.0:7878 ZENTAURI_DATA=/data DOCKER_CONFIG=/data/docker
LABEL io.zentauri.protected="true" org.opencontainers.image.source="https://github.com/SatsuyaSystems/Zentauri"
WORKDIR /app
EXPOSE 7878
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD wget --quiet --spider http://127.0.0.1:7878/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/zentauri"]
