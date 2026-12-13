FROM oven/bun:1.4-alpine AS base
WORKDIR /app

LABEL org.opencontainers.image.title="ZeroERP" \
      org.opencontainers.image.description="Apache 2.0 open-source ERP and PostgreSQL-enforced double-entry accounting ledger" \
      org.opencontainers.image.source="https://github.com/hotcode-dev/zeroerp" \
      org.opencontainers.image.licenses="Apache-2.0"

# Pin Typst >= 0.13 (v0.15.1, krilla PDF backend) static Linux musl binary for Thai statutory PDF rendering
ARG TYPST_VERSION=0.15.1
# shortcut: postgresql19-client comes from Alpine edge until the bun image's Alpine release ships it; switch back to the stable repo then.
RUN apk add --no-cache curl xz && \
    apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main postgresql19-client && \
    ARCH=$(uname -m) && \
    curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${ARCH}-unknown-linux-musl.tar.xz" | \
    tar -xJ --strip-components=1 -C /usr/local/bin "typst-${ARCH}-unknown-linux-musl/typst" && \
    typst --version && \
    addgroup -g 10001 -S zeroerp && \
    adduser -u 10001 -S -G zeroerp -h /app zeroerp && \
    mkdir -p /data/blobs && \
    chown -R zeroerp:zeroerp /data

COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

RUN bun install --frozen-lockfile && \
    bun run build && \
    chown -R zeroerp:zeroerp /app

ENV NODE_ENV=production
USER zeroerp

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${ZEROERP_PORT:-3000}/api/v1/health" >/dev/null || exit 1

CMD ["bun", "apps/api/src/index.ts"]
