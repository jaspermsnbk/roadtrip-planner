# The optional server, bundled. Build context: the repository root.
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY projects ./projects
RUN pnpm build:server

FROM node:24-bookworm-slim
# Which build this is, shown by `GET /health`. The image workflow passes `sha-<short commit>`.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
WORKDIR /app
COPY --from=build /app/dist/server/main.mjs /app/dist/server/merge-worker.mjs ./
# A new volume mounted here takes this owner.
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8787 DB_PATH=/data/roadtrip.sqlite
EXPOSE 8787
CMD ["node", "main.mjs"]
