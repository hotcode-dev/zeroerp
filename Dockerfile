FROM oven/bun:1.4-alpine AS base
WORKDIR /app

# Pin Typst >= 0.13 (v0.15.1, krilla PDF backend) static Linux musl binary for Thai statutory PDF rendering (Milestone 1B.2)
ARG TYPST_VERSION=0.15.1
# shortcut: postgresql19-client comes from Alpine edge until the bun image's Alpine release ships it; switch back to the stable repo then.
RUN apk add --no-cache curl xz && \
    apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main postgresql19-client && \
    ARCH=$(uname -m) && \
    curl -fsSL "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${ARCH}-unknown-linux-musl.tar.xz" | \
    tar -xJ --strip-components=1 -C /usr/local/bin "typst-${ARCH}-unknown-linux-musl/typst" && \
    typst --version

COPY package.json bunfig.toml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

RUN bun install --frozen-lockfile || bun install
RUN bun run build

EXPOSE 3000
CMD ["bun", "apps/api/src/index.ts"]
