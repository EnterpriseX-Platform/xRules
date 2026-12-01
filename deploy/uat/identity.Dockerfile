# xRules IdP (apps/xrules-identity): the OpenID Connect provider. Standalone: it is not built with the other apps.
FROM node:22-alpine AS build
WORKDIR /app
COPY apps/xrules-identity/package.json ./
RUN npm install --omit=dev --no-audit --no-fund --ignore-scripts
COPY apps/xrules-identity/src ./src
COPY apps/xrules-identity/static ./static
COPY apps/xrules-identity/migrations ./migrations

FROM node:22-alpine
RUN apk add --no-cache tini tzdata && addgroup -S app && adduser -S app -G app
ENV TZ=Asia/Bangkok NODE_ENV=production PORT=4700
WORKDIR /app
COPY --from=build --chown=app:app /app /app
USER app
EXPOSE 4700
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.mjs"]
