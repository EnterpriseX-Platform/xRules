-- What callers get from a product is its approved content. Rules and flows have versions; the steps, settings, reasons, words,
-- lists and settings-table values of the product are kept here as one approved copy (src/platform/product-live.ts).
-- Nothing changes for callers on the day of the upgrade: a product that is here now is marked "before", and the API makes its
-- copy from what is live, when the product answers its first call or right before its first edit, whichever comes first.
-- Safe to run again: only the run that adds the column marks products, a copy that exists is never written over.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'topics' AND column_name = 'approved') THEN
    ALTER TABLE "topics" ADD COLUMN "approved" JSONB;
    UPDATE "topics" SET "approved" = jsonb_build_object('before', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  END IF;
END $$;
ALTER TABLE "topics" ADD COLUMN IF NOT EXISTS "approvedVersion" INTEGER NOT NULL DEFAULT 0;
