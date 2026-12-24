-- Segments of a project, data sets and cases made from recorded decisions, and what a case passed on last. One new table and new
-- columns only. Safe to run again.
CREATE TABLE IF NOT EXISTS "segments" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "createdBy" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "segments_projectId_idx" ON "segments"("projectId");
ALTER TABLE "datasets" ADD COLUMN IF NOT EXISTS "createdBy" TEXT;
ALTER TABLE "datasets" ADD COLUMN IF NOT EXISTS "origin" JSONB;
ALTER TABLE "dataset_rows" ADD COLUMN IF NOT EXISTS "answer" JSONB;
ALTER TABLE "test_cases" ADD COLUMN IF NOT EXISTS "lastPass" JSONB;
ALTER TABLE "test_cases" ADD COLUMN IF NOT EXISTS "source" JSONB;
ALTER TABLE "decision_rollups" ADD COLUMN IF NOT EXISTS "segments" JSONB NOT NULL DEFAULT '{}';
