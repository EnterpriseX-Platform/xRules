-- Server-side table operations: sort/filter by status and time on executions, sort connections by last change.
CREATE INDEX IF NOT EXISTS "executions_status_createdAt_idx" ON "executions" ("status", "createdAt");
CREATE INDEX IF NOT EXISTS "connections_projectId_updatedAt_idx" ON "connections" ("projectId", "updatedAt");
