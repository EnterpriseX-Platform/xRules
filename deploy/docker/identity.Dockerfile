# XRules identity (HTTP :4700): sign-in for several applications with the accounts of the Studio (OpenID Connect). Optional:
# without it people sign in at the Studio with their password. Build it from the root of the repository:
#   docker build -f deploy/docker/identity.Dockerfile -t xrules/identity .
FROM node:22-alpine AS build
WORKDIR /app
COPY apps/xrules-identity/package.json ./
RUN npm install --omit=dev --no-audit --no-fund --ignore-scripts
COPY apps/xrules-identity/src ./src
COPY apps/xrules-identity/static ./static
COPY apps/xrules-identity/migrations ./migrations

FROM node:22-alpine
RUN apk add --no-cache tini tzdata && addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
ENV NODE_ENV=production PORT=4700
WORKDIR /app
COPY --from=build --chown=10001:10001 /app /app
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:4700/healthz || exit 1

EXPOSE 4700
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.mjs"]
