ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "api_specs" ADD COLUMN IF NOT EXISTS "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
CREATE TABLE IF NOT EXISTS "list_views" (
  "id" TEXT NOT NULL, "workspaceId" TEXT NOT NULL, "ownerId" TEXT NOT NULL, "kind" TEXT NOT NULL, "list" TEXT NOT NULL,
  "name" TEXT NOT NULL, "shared" BOOLEAN NOT NULL DEFAULT false, "pinned" BOOLEAN NOT NULL DEFAULT false,
  "items" TEXT[] DEFAULT ARRAY[]::TEXT[], "config" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "list_views_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "list_views_workspaceId_list_idx" ON "list_views"("workspaceId", "list");
-- folders become tags: each rule keeps its folder path ("Parent / Child") as a tag, so nothing is lost
WITH RECURSIVE fp AS (
  SELECT id, name::text AS path, "parentId" FROM folders WHERE "parentId" IS NULL
  UNION ALL
  SELECT f.id, fp.path || ' / ' || f.name, f."parentId" FROM folders f JOIN fp ON f."parentId" = fp.id
)
UPDATE rules r SET tags = array_append(r.tags, fp.path)
FROM fp WHERE r."folderId" = fp.id AND NOT (fp.path = ANY(r.tags));
WITH RECURSIVE fp AS (
  SELECT id, name::text AS path, "parentId" FROM folders WHERE "parentId" IS NULL
  UNION ALL
  SELECT f.id, fp.path || ' / ' || f.name, f."parentId" FROM folders f JOIN fp ON f."parentId" = fp.id
)
UPDATE flows fl SET tags = array_append(fl.tags, fp.path)
FROM fp WHERE fl."folderId" = fp.id AND NOT (fp.path = ANY(fl.tags));
