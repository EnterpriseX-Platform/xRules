-- An API is a named, versioned group of operations (api_specs); each operation has a public resource path,
-- its target, field-level schemas (with shared components), examples, errors, a rate limit and a deprecated flag.
ALTER TABLE "api_specs" ADD COLUMN IF NOT EXISTS "ownerTeam" TEXT;
ALTER TABLE "api_specs" ADD COLUMN IF NOT EXISTS "sunsetAt" TIMESTAMP(3);
ALTER TABLE "api_specs" ADD COLUMN IF NOT EXISTS "components" JSONB;
ALTER TABLE "api_specs" ADD COLUMN IF NOT EXISTS "draft" JSONB;
ALTER TABLE "api_specs" ADD COLUMN IF NOT EXISTS "history" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "publicPath" TEXT;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "targetType" TEXT;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "targetId" TEXT;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "rateLimitPerMin" INTEGER;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "deprecated" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "examples" JSONB;
ALTER TABLE "api_operations" ADD COLUMN IF NOT EXISTS "errors" JSONB;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "operationIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
-- existing single-operation APIs keep their public address: /decisions for the gateway, /decisions/{name} otherwise
UPDATE "api_operations" o SET "publicPath" = CASE WHEN s."basePath" = 'decisions' THEN '/decisions' ELSE '/decisions/' || s."basePath" END
FROM "api_specs" s WHERE o."specId" = s.id AND o."publicPath" IS NULL AND o.method = 'POST'
  AND NOT EXISTS (SELECT 1 FROM "api_operations" o2 WHERE o2."specId" = s.id AND o2.method = 'POST' AND o2.id < o.id);
