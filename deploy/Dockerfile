# Muse Deck headless (Slim or Full) — no GUI/display.
# docker build -f deploy/Dockerfile --build-arg EDITION=slim -t muse-deck-slim .
# docker build -f deploy/Dockerfile --build-arg EDITION=full -t muse-deck-full .
ARG EDITION=slim
FROM node:22-bookworm-slim AS base
ENV MUSE_DECK_DATA=/data HOST=0.0.0.0 PORT=8787 \
    CHROMIUM_PATH=/usr/bin/chromium NODE_ENV=production
# wireproxy pinned + SHA-256 verified (same pins as
# scripts/fetch-wireproxy.mjs, upstream windtf/wireproxy v1.1.3).
# An unverified download here would run with the user's VPN keys.
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-noto-core ca-certificates dumb-init curl \
    && arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) wp_sha="e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c" ;; \
         arm64) wp_sha="370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6" ;; \
         *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
       esac \
    && curl -fsSL -o /tmp/wireproxy.tar.gz \
       "https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_${arch}.tar.gz" \
    && echo "${wp_sha}  /tmp/wireproxy.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/wireproxy.tar.gz -C /usr/local/bin wireproxy \
    && chmod 755 /usr/local/bin/wireproxy \
    && rm /tmp/wireproxy.tar.gz && apt-get purge -y curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/ ./
RUN mkdir -p /data && chown -R node:node /app /data && chmod 700 /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["dumb-init","--"]
CMD ["node","server.mjs"]

FROM base AS slim
ENV MUSE_DECK_EDITION=slim

FROM base AS full
ENV MUSE_DECK_EDITION=full
COPY --chown=node:node roomchat/ /app/roomchat-full/

FROM ${EDITION} AS final
