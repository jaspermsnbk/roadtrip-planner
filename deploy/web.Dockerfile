# Builds the static web app and serves it with nginx. Build context: the repository root.
FROM node:24-bookworm-slim AS build
WORKDIR /app
# The version in package.json's "packageManager".
RUN npm install -g pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY angular.json tsconfig.json ./
COPY projects ./projects
RUN pnpm build

FROM nginx:1.30-alpine
# Filled in from the environment when the container starts.
COPY deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist/roadtrip-planner/browser /usr/share/nginx/html
# The build writes the bundled libraries' licenses beside browser/, not in it.
COPY --from=build /app/dist/roadtrip-planner/3rdpartylicenses.txt /usr/share/nginx/html/
# Which build this is, shown by the app's "Versions" dialog. The image workflow passes `sha-<short commit>`.
ARG APP_VERSION=dev
RUN printf '{"version":"%s"}\n' "$APP_VERSION" > /usr/share/nginx/html/version.json
