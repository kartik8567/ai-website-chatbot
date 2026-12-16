# syntax=docker/dockerfile:1

# ---- deps: production node_modules only ----
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---- runtime: small, non-root ----
FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    PORT=8202
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node config ./config
COPY --chown=node:node knowledge ./knowledge
COPY --chown=node:node scripts/build-kb.mjs ./scripts/build-kb.mjs
USER node
EXPOSE 8202
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8202)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The same image runs the API (default), the worker (`node src/worker.js`) and migrations (`node src/cli/migrate.js`).
CMD ["node", "src/server.js"]
