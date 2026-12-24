-- "One organization per account" is held by an index that is not in schema.prisma (not every database has it: it was not made where
-- an account already sat in two organizations). So "prisma db push" on a migrated database would drop it and "prisma migrate diff"
-- reports it. Prisma leaves partial indexes alone: here is the same rule as a partial index, as every row has a userId.
-- Safe to run again.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'workspace_members_userId_one_org' AND indexdef NOT LIKE '% WHERE %') THEN
    DROP INDEX "workspace_members_userId_one_org";
    CREATE UNIQUE INDEX "workspace_members_userId_one_org" ON "workspace_members" ("userId") WHERE "userId" IS NOT NULL;
  END IF;
END $$;
