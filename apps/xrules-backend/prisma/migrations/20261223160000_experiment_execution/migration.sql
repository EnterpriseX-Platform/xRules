-- When decision records are deleted, the decisions of experiments that name them are found by that id (src/platform/retention.ts).
-- One new index. Safe to run again.
CREATE INDEX IF NOT EXISTS "experiment_decisions_executionId_idx" ON "experiment_decisions" ("executionId");
