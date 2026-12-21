# syntax=docker/dockerfile:1

FROM oven/bun:1.5.0 AS base
WORKDIR /app

FROM base AS install
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile --production

FROM base AS release
ENV NODE_ENV=production
COPY --from=install /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["bun", "src/server.ts"]
