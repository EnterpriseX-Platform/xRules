# XRules engine (HTTP :50051, gRPC :50060). Build it from its own folder:
#   docker build -f deploy/docker/engine.Dockerfile -t xrules/engine apps/xrules-engine

# Build stage
FROM rust:1.93.1-alpine AS build
RUN apk add --no-cache musl-dev pkgconfig openssl-dev protobuf
WORKDIR /app

# Cache deps
COPY Cargo.toml Cargo.lock ./
COPY build.rs ./
COPY proto ./proto
RUN mkdir src && echo 'fn main(){}' > src/main.rs && cargo build --release && rm -rf src target/release/xrules-engine target/release/xrules-engine.d

COPY src ./src
RUN touch src/main.rs && cargo build --release

# Runtime
FROM alpine:3.19
RUN apk add --no-cache ca-certificates tini libgcc tzdata && addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
WORKDIR /app
COPY --from=build /app/target/release/xrules-engine /usr/local/bin/xrules-engine
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO /dev/null http://127.0.0.1:50051/api/v1/health || exit 1

# the program says which one it is (/health)
ARG XRULES_VERSION=
ENV XRULES_VERSION=$XRULES_VERSION
EXPOSE 50051 50060
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/usr/local/bin/xrules-engine"]
