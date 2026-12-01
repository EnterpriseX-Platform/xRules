-- Server-side table operations: sort/filter by status and time on executions, sort connections by last change.
CREATE INDEX IF NOT EXISTS "executions_status_createdAt_idx" ON "executions" ("status", "createdAt");
CREATE INDEX IF NOT EXISTS "connections_projectId_updatedAt_idx" ON "connections" ("projectId", "updatedAt");
CREATE INDEX IF NOT EXISTS "alert_events_status_startedAt_idx" ON "alert_events" ("status", "startedAt");
CREATE INDEX IF NOT EXISTS "webhooks_workspaceId_createdAt_idx" ON "webhooks" ("workspaceId", "createdAt");
