# Muse Deck headless (Slim or Full) — no GUI/display.
# docker build -f deploy/Dockerfile --build-arg EDITION=slim -t muse-deck-slim .
# docker build -f deploy/Dockerfile --build-arg EDITION=full -t muse-deck-full .
ARG EDITION=slim
FROM node:22-bookworm-slim AS base
ENV MUSE_DECK_DATA=/data HOST=0.0.0.0 PORT=8787 \
    CHROMIUM_PATH=/usr/bin/chromium NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-noto-core ca-certificates dumb-init curl \
    && arch="$(dpkg --print-architecture)" \
    && curl -fsSL -o /tmp/wireproxy.tar.gz \
       "https://github.com/pufferffish/wireproxy/releases/download/v1.1.3/wireproxy_linux_${arch}.tar.gz" \
    && tar -xzf /tmp/wireproxy.tar.gz -C /usr/local/bin wireproxy \
    && rm /tmp/wireproxy.tar.gz && apt-get purge -y curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server/package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server/ ./
RUN mkdir -p /data && chown -R node:node /app /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8787/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["dumb-init","--"]
CMD ["node","server.mjs"]

FROM base AS slim
ENV MUSE_DECK_EDITION=slim

FROM base AS full
ENV MUSE_DECK_EDITION=full
COPY --chown=node:node roomchat/ /app/roomchat-full/

FROM ${EDITION} AS final
