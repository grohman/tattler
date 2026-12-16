FROM node:24.24.0-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS test
RUN apt-get update \
    && apt-get install -y --no-install-recommends redis-server \
    && rm -rf /var/lib/apt/lists/*
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY server.js ./
COPY lib/ ./lib/
COPY test/ ./test/
USER node
CMD ["npm", "test"]

FROM base AS runtime
ENV NODE_ENV=production
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server.js ./
COPY lib/ ./lib/
COPY docker/production.json ./config/production.json
USER node
EXPOSE 58008
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + require('config').app.port + '/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server.js"]
