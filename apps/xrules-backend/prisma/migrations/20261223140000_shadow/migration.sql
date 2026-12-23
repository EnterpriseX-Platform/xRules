-- A product run beside the system it replaces. New tables only.
CREATE TABLE IF NOT EXISTS "shadow_runs" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "topicId" TEXT NOT NULL,
    "pairs" JSONB NOT NULL DEFAULT '[]',
    "ignore" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "keepDays" INTEGER NOT NULL DEFAULT 90,
    "startedBy" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shadow_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "shadow_runs_topicId_key" ON "shadow_runs"("topicId");

CREATE TABLE IF NOT EXISTS "shadow_answers" (
    "id" TEXT NOT NULL,
    "topicId" TEXT NOT NULL,
    "key" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "input" JSONB NOT NULL,
    "theirs" JSONB NOT NULL,
    "ours" JSONB,
    "diffs" JSONB NOT NULL DEFAULT '[]',
    "same" BOOLEAN NOT NULL,
    "error" TEXT,
    "ms" INTEGER,
    "verdict" TEXT,
    "note" TEXT,
    "verdictBy" TEXT,
    "verdictAt" TIMESTAMP(3),
    "comparedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shadow_answers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "shadow_answers_topicId_key_key" ON "shadow_answers"("topicId", "key");
CREATE INDEX IF NOT EXISTS "shadow_answers_topicId_at_idx" ON "shadow_answers"("topicId", "at");
CREATE INDEX IF NOT EXISTS "shadow_answers_topicId_same_at_idx" ON "shadow_answers"("topicId", "same", "at");
