-- Simulation results kept per row as columns (one row per run, chunk and column; values packed and compressed) so
-- dashboards aggregate 1.5M rows on the server; and the dashboards people build on them (per product, or shared).
CREATE TABLE IF NOT EXISTS "sim_cols" (
  "runId" TEXT NOT NULL,
  "chunk" INTEGER NOT NULL,
  "col" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "rows" INTEGER NOT NULL,
  "dict" JSONB,
  "data" BYTEA NOT NULL,
  CONSTRAINT "sim_cols_pkey" PRIMARY KEY ("runId", "chunk", "col")
);
CREATE TABLE IF NOT EXISTS "dashboards" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "topicId" TEXT,
  "name" TEXT NOT NULL,
  "shared" BOOLEAN NOT NULL DEFAULT false,
  "template" BOOLEAN NOT NULL DEFAULT false,
  "owner" TEXT,
  "source" JSONB NOT NULL,
  "spec" JSONB NOT NULL,
  "pins" JSONB,
  "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "reportNext" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dashboards_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "dashboards_projectId_idx" ON "dashboards"("projectId");
CREATE INDEX IF NOT EXISTS "dashboards_reportNext_idx" ON "dashboards"("reportNext");
-- the dashboard a person last opened on a product's simulation results (the default next time)
CREATE TABLE IF NOT EXISTS "dashboard_prefs" (
  "userId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "dashboardId" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dashboard_prefs_pkey" PRIMARY KEY ("userId", "scope")
);
