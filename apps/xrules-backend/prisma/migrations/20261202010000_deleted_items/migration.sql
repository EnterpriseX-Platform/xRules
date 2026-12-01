CREATE TABLE IF NOT EXISTS "deleted_items" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "projectId" TEXT,
  "kind" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "deletedBy" TEXT,
  "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "restoredAt" TIMESTAMP(3),
  CONSTRAINT "deleted_items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "deleted_items_workspaceId_restoredAt_idx" ON "deleted_items"("workspaceId", "restoredAt");
