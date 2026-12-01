-- Next-best-offer decisions and their outcomes (adaptive models learn from them)
CREATE TABLE IF NOT EXISTS "adaptive_decisions" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "key" TEXT,
    "input" JSONB NOT NULL,
    "offers" JSONB NOT NULL,
    "outcome" TEXT,
    "offer" TEXT,
    "outcomeAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "adaptive_decisions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "adaptive_decisions_setId_key_createdAt_idx" ON "adaptive_decisions"("setId", "key", "createdAt");
