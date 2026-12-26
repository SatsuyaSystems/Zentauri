FROM rust:1-alpine@sha256:1906bb6dd3d6de828a5b0707f06fb35c1f1de4e79c3bceb0193df54e7caa6d32 AS builder
WORKDIR /build
RUN apk add --no-cache musl-dev
RUN mkdir -p /runtime/etc/apk && cp -r /etc/apk/keys /etc/apk/repositories /runtime/etc/apk/ && apk add --no-cache --initdb --root /runtime openssl
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked --mount=type=cache,target=/build/target,sharing=locked cargo build --locked --release -j2 && cp target/release/zentauri-agent /build/zentauri-agent

FROM scratch
COPY --from=builder /runtime/ /
COPY --from=builder /build/zentauri-agent /usr/local/bin/zentauri-agent
ENV PATH=/usr/local/bin:/usr/bin
LABEL io.zentauri.protected="true" org.opencontainers.image.source="https://github.com/SatsuyaSystems/Zentauri"
EXPOSE 9001
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/usr/local/bin/zentauri-agent","health"]
ENTRYPOINT ["/usr/local/bin/zentauri-agent"]
