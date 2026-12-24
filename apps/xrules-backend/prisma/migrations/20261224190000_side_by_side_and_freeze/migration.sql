-- Which answers were compared, who gave ours and what the old system said at the baseline; the days on which the rules of a project
-- are not changed. New columns and one new table. Safe to run again.
ALTER TABLE "shadow_runs" ADD COLUMN IF NOT EXISTS "baselineAt" TIMESTAMP(3);
ALTER TABLE "shadow_runs" ADD COLUMN IF NOT EXISTS "baselineBy" TEXT;
ALTER TABLE "shadow_answers" ADD COLUMN IF NOT EXISTS "fields" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "shadow_answers" ADD COLUMN IF NOT EXISTS "rules" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "shadow_answers" ADD COLUMN IF NOT EXISTS "answeredBy" TEXT;
ALTER TABLE "shadow_answers" ADD COLUMN IF NOT EXISTS "baseline" JSONB;
ALTER TABLE "shadow_answers" ADD COLUMN IF NOT EXISTS "moved" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "shadow_answers_topicId_moved_at_idx" ON "shadow_answers"("topicId", "moved", "at");

CREATE TABLE IF NOT EXISTS "project_freezes" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "toDay" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "exceptions" JSONB NOT NULL DEFAULT '[]',
    "setBy" TEXT,
    "setAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_freezes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "project_freezes_projectId_key" ON "project_freezes"("projectId");
