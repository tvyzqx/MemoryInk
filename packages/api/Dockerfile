# ---- Build stage ----
# Debian trixie: Ghostscript 10.05.1 writes native PDF/X-4 (-dPDFX=4); bookworm's 10.0.0 cannot.
FROM node:24-trixie-slim AS builder

RUN corepack enable && corepack prepare pnpm@9 --activate

# Chromium comes from Debian in the runtime image — skip Puppeteer's download
ENV PUPPETEER_SKIP_DOWNLOAD=true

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
RUN pnpm install --frozen-lockfile --filter "!@memoryink/web"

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
FROM node:24-trixie-slim AS production

# Chromium renders the pages, Ghostscript converts to CMYK / PDF/X,
# fonts provide sensible defaults for text without web fonts.
# Ghostscript must be >= 10.05 for PDF/X-4 (older versions fall back to PDF/X-3).
# libheif-examples (heif-dec) converts HEVC-coded HEIC for previews and export (sharp cannot).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
     chromium ghostscript libheif-examples libheif-plugin-libde265 fonts-dejavu-core fonts-liberation fonts-noto-core wget ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@9 --activate

ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./

COPY packages/core/package.json ./packages/core/
COPY packages/image-analyzer/package.json ./packages/image-analyzer/
COPY packages/layout-engine/package.json ./packages/layout-engine/
COPY packages/pdf-exporter/package.json ./packages/pdf-exporter/
COPY packages/api/package.json ./packages/api/

# Install production deps only
RUN pnpm install --frozen-lockfile --prod --filter "!@memoryink/web"

# Copy built artifacts
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/image-analyzer/dist ./packages/image-analyzer/dist
COPY --from=builder /app/packages/layout-engine/dist ./packages/layout-engine/dist
COPY --from=builder /app/packages/pdf-exporter/dist ./packages/pdf-exporter/dist
COPY --from=builder /app/packages/api/dist ./packages/api/dist

# Copy templates (loaded by the export route)
COPY templates ./templates

# Optional: mount ICC profiles (e.g. ISOcoated_v2_eci.icc for Fogra39) here
RUN mkdir -p /app/data/uploads /app/data/exports /app/data/tmp /app/icc

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data \
    UPLOAD_DIR=/app/data/uploads \
    EXPORT_DIR=/app/data/exports \
    TEMP_DIR=/app/data/tmp \
    TEMPLATES_DIR=/app/templates \
    MEMORYINK_ICC_DIR=/app/icc

EXPOSE 3001

CMD ["node", "packages/api/dist/index.js"]
