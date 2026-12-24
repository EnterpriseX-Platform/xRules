-- Which program gave a decision (empty for those of before), and the change history of one item. One new column, one new index.
-- Safe to run again.
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "programVersion" TEXT;
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_resourceId_createdAt_idx" ON "audit_logs"("workspaceId", "resourceId", "createdAt");
