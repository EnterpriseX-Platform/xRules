-- Limits that every decision of a product or project must keep, and how many decisions broke each per hour. New table and one
-- new column. Safe to run again.
CREATE TABLE IF NOT EXISTS "decision_limits" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "topicId" TEXT,
    "draft" JSONB,
    "live" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "decision_limits_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "decision_limits_projectId_idx" ON "decision_limits"("projectId");
ALTER TABLE "decision_rollups" ADD COLUMN IF NOT EXISTS "limits" JSONB NOT NULL DEFAULT '{}';
