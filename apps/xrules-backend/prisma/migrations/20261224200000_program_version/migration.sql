-- Which program gave a decision (empty for those of before). One new column. Nothing else belongs here: until this ends no decision is written
-- down. Safe to run again.
ALTER TABLE "executions" ADD COLUMN IF NOT EXISTS "programVersion" TEXT;
