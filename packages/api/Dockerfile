# ---- Build stage ----
FROM node:20-alpine AS builder

RUN corepack enable && corepack prepare pnpm@9 --activate

WORKDIR /app

# Copy workspace manifests
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./

# Copy package manifests (needed for pnpm install)
COPY packages/core/package.json ./packages/core/
COPY packages/image-analyzer/package.json ./packages/image-analyzer/
COPY packages/layout-engine/package.json ./packages/layout-engine/
COPY packages/pdf-exporter/package.json ./packages/pdf-exporter/
COPY packages/api/package.json ./packages/api/

# Install all dependencies
RUN pnpm install --frozen-lockfile

# Copy source code
COPY packages/core ./packages/core
COPY packages/image-analyzer ./packages/image-analyzer
COPY packages/layout-engine ./packages/layout-engine
COPY packages/pdf-exporter ./packages/pdf-exporter
COPY packages/api ./packages/api

# Build packages in dependency order
RUN pnpm --filter @memoryink/core build
RUN pnpm --filter @memoryink/layout-engine build
RUN pnpm --filter @memoryink/pdf-exporter build
RUN pnpm --filter @memoryink/api build

# ---- Production stage ----
FROM node:20-alpine AS production

RUN corepack enable && corepack prepare pnpm@9 --activate

WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./

COPY packages/core/package.json ./packages/core/
COPY packages/image-analyzer/package.json ./packages/image-analyzer/
COPY packages/layout-engine/package.json ./packages/layout-engine/
COPY packages/pdf-exporter/package.json ./packages/pdf-exporter/
COPY packages/api/package.json ./packages/api/

# Install production deps only
RUN pnpm install --frozen-lockfile --prod

# Copy built artifacts
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/image-analyzer/dist ./packages/image-analyzer/dist
COPY --from=builder /app/packages/layout-engine/dist ./packages/layout-engine/dist
COPY --from=builder /app/packages/pdf-exporter/dist ./packages/pdf-exporter/dist
COPY --from=builder /app/packages/api/dist ./packages/api/dist

# Copy templates
COPY templates ./templates

RUN mkdir -p /app/data/uploads /app/data/exports

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV UPLOAD_DIR=/app/data/uploads
ENV EXPORT_DIR=/app/data/exports

EXPOSE 3001

CMD ["node", "packages/api/dist/index.js"]
