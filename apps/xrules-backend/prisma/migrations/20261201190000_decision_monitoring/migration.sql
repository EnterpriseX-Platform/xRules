ALTER TABLE "alert_events" ADD COLUMN IF NOT EXISTS "details" JSONB;
ALTER TABLE "alert_rules" ADD COLUMN IF NOT EXISTS "config" JSONB;

CREATE TABLE IF NOT EXISTS "decision_monitor_profiles" (
  "id" TEXT NOT NULL,
  "topicId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "scoreField" TEXT,
  "limitField" TEXT,
  "approveOutcomes" TEXT[] DEFAULT ARRAY['Approve']::TEXT[],
  "keyFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "cuts" JSONB NOT NULL DEFAULT '{}',
  "expected" JSONB,
  "expectedBad" JSONB,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "decision_monitor_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "decision_monitor_profiles_topicId_key" ON "decision_monitor_profiles"("topicId");
CREATE INDEX IF NOT EXISTS "decision_monitor_profiles_projectId_idx" ON "decision_monitor_profiles"("projectId");

CREATE TABLE IF NOT EXISTS "decision_rollups" (
  "id" TEXT NOT NULL,
  "topicId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "hour" TIMESTAMP(3) NOT NULL,
  "n" INTEGER NOT NULL DEFAULT 0,
  "errors" INTEGER NOT NULL DEFAULT 0,
  "approved" INTEGER NOT NULL DEFAULT 0,
  "limitSum" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "limitN" INTEGER NOT NULL DEFAULT 0,
  "outcomes" JSONB NOT NULL DEFAULT '{}',
  "reasons" JSONB NOT NULL DEFAULT '{}',
  "score" JSONB NOT NULL DEFAULT '{}',
  "fields" JSONB NOT NULL DEFAULT '{}',
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "decision_rollups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "decision_rollups_topicId_hour_key" ON "decision_rollups"("topicId", "hour");
CREATE INDEX IF NOT EXISTS "decision_rollups_projectId_hour_idx" ON "decision_rollups"("projectId", "hour");

CREATE TABLE IF NOT EXISTS "decision_outcomes" (
  "id" TEXT NOT NULL,
  "executionId" TEXT NOT NULL,
  "topicId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "bad" BOOLEAN NOT NULL,
  "outcomeDate" TIMESTAMP(3) NOT NULL,
  "decidedAt" TIMESTAMP(3) NOT NULL,
  "scoreBin" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "decision_outcomes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "decision_outcomes_executionId_key" ON "decision_outcomes"("executionId");
CREATE INDEX IF NOT EXISTS "decision_outcomes_topicId_decidedAt_idx" ON "decision_outcomes"("topicId", "decidedAt");

CREATE TABLE IF NOT EXISTS "monitor_notifications" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "href" TEXT,
  "readBy" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "monitor_notifications_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "monitor_notifications_workspaceId_createdAt_idx" ON "monitor_notifications"("workspaceId", "createdAt");
