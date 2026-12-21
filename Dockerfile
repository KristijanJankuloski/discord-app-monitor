FROM node:26.3.1-alpine

ARG VERSION=dev
ARG SOURCE_URL=
LABEL org.opencontainers.image.title="discord-monitor" \
      org.opencontainers.image.description="Posts Sentry issues and uptime alerts to Discord channels" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="${SOURCE_URL}"

ENV NODE_ENV=production \
    DATA_DIR=/data \
    CONFIG_PATH=/config/config.yaml

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src

# A new named volume copies this directory's owner, so the non-root user can write to it.
RUN mkdir -p /data && chown node:node /data
USER node

HEALTHCHECK --interval=60s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "src/healthcheck.ts"]

CMD ["node", "src/index.ts"]
