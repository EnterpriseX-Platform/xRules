ALTER TABLE "review_requests" ADD COLUMN IF NOT EXISTS "signedOffBy" TEXT;
ALTER TABLE "review_requests" ADD COLUMN IF NOT EXISTS "signedOffAt" TIMESTAMP(3);
ALTER TABLE "review_requests" ADD COLUMN IF NOT EXISTS "signOffNote" TEXT;
