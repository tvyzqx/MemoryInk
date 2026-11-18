# ---- Build stage ----
FROM node:24-alpine AS builder

RUN corepack enable && corepack prepare pnpm@9 --activate

WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./

COPY packages/core/package.json ./packages/core/
COPY packages/layout-engine/package.json ./packages/layout-engine/
COPY packages/web/package.json ./packages/web/

RUN pnpm install --frozen-lockfile --filter "@memoryink/web..."

COPY packages/core ./packages/core
COPY packages/layout-engine ./packages/layout-engine
COPY packages/web ./packages/web
# page/book templates are imported by the frontend at build time
COPY templates ./templates

# URL of the MemoryInk API as seen from the browser
ARG VITE_API_URL=http://localhost:3001
ENV VITE_API_URL=$VITE_API_URL

RUN pnpm --filter @memoryink/core build
RUN pnpm --filter @memoryink/layout-engine build
RUN pnpm --filter @memoryink/web build

# ---- Production stage ----
FROM nginx:alpine AS production

COPY --from=builder /app/packages/web/dist /usr/share/nginx/html

# SPA routing: serve index.html for all routes
COPY packages/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
