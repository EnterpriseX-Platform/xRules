-- What the Cache step of a flow keeps for a while, shared by every copy of the server. New table only.
CREATE TABLE IF NOT EXISTS "kept_values" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "kept_values_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "kept_values_expiresAt_idx" ON "kept_values"("expiresAt");
