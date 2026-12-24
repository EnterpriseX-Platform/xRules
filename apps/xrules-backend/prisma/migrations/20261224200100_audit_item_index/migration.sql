-- The change history of one item. One new index, apart from the new column of executions, so that the time it takes on a large table keeps
-- no decision waiting. Safe to run again.
CREATE INDEX IF NOT EXISTS "audit_logs_workspaceId_resourceId_createdAt_idx" ON "audit_logs"("workspaceId", "resourceId", "createdAt");
