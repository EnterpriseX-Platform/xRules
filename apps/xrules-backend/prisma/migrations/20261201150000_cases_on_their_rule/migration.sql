-- Test suites are gone from the studio: every case lives on its rule or product. A case that was linked to its rule only
-- through "ruleId" (the old suite screens) is put on that rule's Test tab; suite links are kept in "suiteIds" untouched.
UPDATE "test_cases" SET "targetType" = 'rule', "targetId" = "ruleId"
WHERE "ruleId" IS NOT NULL AND "targetId" IS NULL;
