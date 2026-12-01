CREATE TABLE IF NOT EXISTS "topic_baselines" (
  "id" TEXT NOT NULL,
  "topicId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "takenBy" TEXT,
  "note" TEXT,
  "stages" JSONB,
  "rules" JSONB NOT NULL,
  "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "topic_baselines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "topic_baselines_topicId_key" ON "topic_baselines"("topicId");
-- baselines kept inside topic settings before this table move here
INSERT INTO "topic_baselines" ("id", "topicId", "projectId", "takenBy", "note", "stages", "rules", "takenAt")
SELECT 'bl' || md5(t."id"), t."id", t."projectId", t."settings"->'baseline'->>'by', t."settings"->'baseline'->>'note', t."settings"->'baseline'->'stages', t."settings"->'baseline'->'rules',
       COALESCE((t."settings"->'baseline'->>'at')::timestamp, CURRENT_TIMESTAMP)
FROM "topics" t WHERE t."settings" ? 'baseline' AND jsonb_typeof(t."settings"->'baseline'->'rules') = 'object'
ON CONFLICT ("topicId") DO NOTHING;
