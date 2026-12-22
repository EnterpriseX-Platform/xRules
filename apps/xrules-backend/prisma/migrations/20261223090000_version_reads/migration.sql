-- What an approved rule version reads outside itself (reasons, words, lists, settings-table values), as it was when the version
-- was approved, for the products that call the rule (src/platform/product-live.ts). Empty = nothing it reads was edited since the
-- approval: the API fills it in at the first call or right before the first edit, whichever comes first. Safe to run again.
ALTER TABLE "rule_versions" ADD COLUMN IF NOT EXISTS "reads" JSONB;
ALTER TABLE "rule_versions" ADD COLUMN IF NOT EXISTS "readsAt" TIMESTAMP(3);
