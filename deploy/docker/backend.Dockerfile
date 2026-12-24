# XRules backend (the API). Build it from the root of the repository:
#   docker build -f deploy/docker/backend.Dockerfile -t xrules/backend .
# The image starts the API only. The database is made and brought up to date before that, by one copy, with
#   node dist/install/database.js migrate        (docker-compose.production.yml, Helm and k8s do it)

FROM node:20-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /app

COPY package.json package-lock.json turbo.json ./
COPY apps/xrules-backend/package.json apps/xrules-backend/
RUN npm ci --workspace apps/xrules-backend --include-workspace-root --ignore-scripts
# the engines of Prisma belong in the image: an installation without a way to the internet cannot load them when it starts
RUN npm rebuild @prisma/engines && ls node_modules/@prisma/engines/schema-engine-*

COPY apps/xrules-backend ./apps/xrules-backend
WORKDIR /app/apps/xrules-backend
RUN npx prisma generate && npm run build

FROM node:20-alpine
# the user has a number, so that Kubernetes can tell that it is not root
RUN apk add --no-cache tini openssl tzdata && addgroup -S -g 10001 app && adduser -S -u 10001 -G app app
# what is running, for the records of decisions; empty = not known
ARG XRULES_VERSION=
ENV NODE_ENV=production PORT=4000 XRULES_VERSION=$XRULES_VERSION
WORKDIR /app
COPY --from=build --chown=10001:10001 /app/node_modules /app/node_modules
COPY --from=build --chown=10001:10001 /app/apps/xrules-backend /app/apps/xrules-backend
WORKDIR /app/apps/xrules-backend
USER 10001:10001

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:4000/health || exit 1

# the program says which one it is (/health, and in every decision it records)
ARG XRULES_VERSION=
ENV XRULES_VERSION=$XRULES_VERSION
EXPOSE 4000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
