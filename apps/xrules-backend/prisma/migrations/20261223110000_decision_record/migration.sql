-- A product decided by its id keeps an execution (src/platform/decision-record.ts). A decision of a running experiment names that
-- execution, so Monitor counts the two as one; empty for decisions of before. Safe to run again.
ALTER TABLE "experiment_decisions" ADD COLUMN IF NOT EXISTS "executionId" TEXT;
CREATE INDEX IF NOT EXISTS "executions_projectId_createdAt_idx" ON "executions" ("projectId", "createdAt");
