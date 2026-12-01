-- An operation may run a pinned release, or the release live in a named environment (a stage of the promotion path)
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "environment" TEXT;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "releaseId" TEXT;
