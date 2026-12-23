# ==========================================
# XRULES Studio - Next.js Dockerfile
# Build it from the root of the repository, which holds the lock file and the guide shown on the Help page:
#   docker build -f apps/xrules-studio/Dockerfile .
# ==========================================

# Stage 1: Builder
FROM node:20-alpine AS builder
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json turbo.json ./
COPY apps/xrules-studio/package.json apps/xrules-studio/
RUN npm ci --workspace apps/xrules-studio --include-workspace-root --ignore-scripts

COPY apps/xrules-studio ./apps/xrules-studio
COPY docs/user-guide.md ./docs/user-guide.md
WORKDIR /app/apps/xrules-studio

ENV NEXT_TELEMETRY_DISABLED=1
# next build stops at the first type error; when it fails, list them all
RUN mkdir -p public && (npm run build || (npx --no-install tsc --noEmit -p . ; exit 1))

# Stage 2: Runner
FROM node:20-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Create non-root user
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Copy necessary files: the standalone server keeps the folders of the repository
COPY --from=builder --chown=nextjs:nodejs /app/apps/xrules-studio/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/xrules-studio/.next/static ./apps/xrules-studio/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/xrules-studio/public ./apps/xrules-studio/public

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "apps/xrules-studio/server.js"]
