-- What was sent to each webhook, and which key took the place of a rotated one. New table and one new column. The body is dropped
-- when it was sent. Safe to run again.
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
    "id" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "body" TEXT,
    "test" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "statusCode" INTEGER,
    "error" TEXT,
    "ms" INTEGER,
    "nextAt" TIMESTAMP(3),
    "lastAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_deliveries_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "webhooks"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "webhook_deliveries_webhookId_createdAt_idx" ON "webhook_deliveries"("webhookId", "createdAt");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_webhookId_status_nextAt_idx" ON "webhook_deliveries"("webhookId", "status", "nextAt");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_status_nextAt_idx" ON "webhook_deliveries"("status", "nextAt");
CREATE INDEX IF NOT EXISTS "webhook_deliveries_createdAt_idx" ON "webhook_deliveries"("createdAt");
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "replacedById" TEXT;
