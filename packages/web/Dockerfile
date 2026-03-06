# ---- Build stage ----
FROM node:20-alpine AS builder

RUN corepack enable && corepack prepare pnpm@9 --activate

WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./

COPY packages/core/package.json ./packages/core/
COPY packages/web/package.json ./packages/web/

RUN pnpm install --frozen-lockfile

COPY packages/core ./packages/core
COPY packages/web ./packages/web

RUN pnpm --filter @memoryink/core build
RUN pnpm --filter @memoryink/web build

# ---- Production stage ----
FROM nginx:alpine AS production

COPY --from=builder /app/packages/web/dist /usr/share/nginx/html

# SPA routing: serve index.html for all routes
COPY packages/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
