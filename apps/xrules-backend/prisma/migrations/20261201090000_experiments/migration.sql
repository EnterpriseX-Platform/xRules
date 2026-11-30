CREATE TABLE IF NOT EXISTS "experiments" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "topicId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "changes" JSONB NOT NULL DEFAULT '{}',
  "percent" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "stickyBy" TEXT,
  "salt" TEXT NOT NULL,
  "settings" JSONB,
  "lastBacktest" JSONB,
  "before" JSONB,
  "createdBy" TEXT,
  "promotedBy" TEXT,
  "approvedBy" TEXT,
  "promotedAt" TIMESTAMP(3),
  "rolledBackAt" TIMESTAMP(3),
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "experiments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "experiments_topicId_idx" ON "experiments"("topicId");
CREATE TABLE IF NOT EXISTS "experiment_decisions" (
  "id" TEXT NOT NULL,
  "experimentId" TEXT NOT NULL,
  "arm" TEXT NOT NULL,
  "key" TEXT,
  "outcome" TEXT,
  "result" TEXT,
  "line" DOUBLE PRECISION,
  "ms" INTEGER,
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiment_decisions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "experiment_decisions_experimentId_createdAt_idx" ON "experiment_decisions"("experimentId", "createdAt");
