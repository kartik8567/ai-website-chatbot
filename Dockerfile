# Debian slim (glibc), not Alpine: ONNX Runtime, which runs the embedding model, ships glibc binaries.

# ---- deps: production node_modules only ----
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force \
 # ONNX Runtime ships binaries for every OS and CPU; keep only this image's (saves ~170 MB).
 && ORT=node_modules/onnxruntime-node/bin/napi-v3 \
 && rm -rf "$ORT/darwin" "$ORT/win32" \
 && find "$ORT/linux" -mindepth 1 -maxdepth 1 ! -name "$(node -p process.arch)" -exec rm -rf {} +

# ---- model: download the embedding model once, at build time ----
FROM deps AS model
ARG EMBEDDING_MODEL=Xenova/bge-small-en-v1.5
COPY src/retrieval ./src/retrieval
COPY scripts/fetch-model.mjs ./scripts/fetch-model.mjs
RUN node scripts/fetch-model.mjs "$EMBEDDING_MODEL" /app/models

# ---- runtime: small, non-root, no network needed at runtime ----
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8202 \
    EMBEDDING_CACHE_DIR=/app/models
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=model --chown=node:node /app/models ./models
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node config ./config
COPY --chown=node:node knowledge ./knowledge
COPY --chown=node:node scripts ./scripts
USER node
EXPOSE 8202
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8202)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The same image runs the API (default), the worker (`node src/worker.js`) and migrations (`node src/cli/migrate.js`).
CMD ["node", "src/server.js"]
