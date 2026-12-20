# Bar Stock Check. Node 22.13+ is needed for the built-in node:sqlite.
FROM node:22-slim

ENV NODE_ENV=production \
    BAR_INVENTORY_HOST=0.0.0.0 \
    BAR_INVENTORY_PORT=4173 \
    BAR_INVENTORY_DB=/app/data/inventory.db

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
# The database folder is mounted here; it must belong to the non-root user the app runs as.
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "server.mjs"]
