-- Who asked for a request and who signed it off, by person and not only by e-mail address: an address can change while the
-- request waits. Requests that wait on the day of the upgrade get the person their address belongs to now. Safe to run again.
ALTER TABLE "review_requests" ADD COLUMN IF NOT EXISTS "submittedById" TEXT;
ALTER TABLE "review_requests" ADD COLUMN IF NOT EXISTS "signedOffById" TEXT;
UPDATE "review_requests" r SET "submittedById" = u."id" FROM "users" u WHERE r."status" = 'PENDING' AND r."submittedById" IS NULL AND (u."email" = r."submittedBy" OR u."id" = r."submittedBy");
UPDATE "review_requests" r SET "signedOffById" = u."id" FROM "users" u WHERE r."status" = 'PENDING' AND r."signedOffById" IS NULL AND (u."email" = r."signedOffBy" OR u."id" = r."signedOffBy");
