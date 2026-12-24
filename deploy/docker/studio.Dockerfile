# XRules Studio. Build it from the root of the repository:
#   docker build -f deploy/docker/studio.Dockerfile -t xrules/studio .
# The address of the API is written into the pages when they are built; setting it when the container starts does nothing.
#   /_studio (default)      the API is under this path on the Studio's own host: Helm, k8s and every reverse proxy
#   http://localhost:4000   the API has an address of its own: docker-compose.production.yml

FROM node:20-alpine AS build
WORKDIR /app
ARG NEXT_PUBLIC_BACKEND_URL=/_studio
ARG NEXT_PUBLIC_BASE_PATH=
ENV NEXT_PUBLIC_BACKEND_URL=$NEXT_PUBLIC_BACKEND_URL NEXT_PUBLIC_BASE_PATH=$NEXT_PUBLIC_BASE_PATH NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json turbo.json ./
COPY apps/xrules-studio/package.json apps/xrules-studio/
RUN npm ci --workspace apps/xrules-studio --include-workspace-root --ignore-scripts

COPY apps/xrules-studio ./apps/xrules-studio
# the Help page is made from the guide while the Studio is built
COPY docs/user-guide.md ./docs/user-guide.md
WORKDIR /app/apps/xrules-studio
RUN mkdir -p public && npm run build

FROM node:20-alpine
RUN apk add --no-cache tini tzdata && addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
ARG NEXT_PUBLIC_BASE_PATH=
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1 BASE_PATH=$NEXT_PUBLIC_BASE_PATH
WORKDIR /app
# the standalone server keeps the folders of the repository
COPY --from=build --chown=10001:10001 /app/apps/xrules-studio/.next/standalone ./
COPY --from=build --chown=10001:10001 /app/apps/xrules-studio/.next/static ./apps/xrules-studio/.next/static
COPY --from=build --chown=10001:10001 /app/apps/xrules-studio/public ./apps/xrules-studio/public
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO /dev/null "http://127.0.0.1:3000$BASE_PATH/login" || exit 1

EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/xrules-studio/server.js"]
