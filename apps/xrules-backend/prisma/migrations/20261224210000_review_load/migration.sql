-- Which outcomes a person looks at, and how many of them the people can take a day. Two new columns. Safe to run again.
ALTER TABLE "decision_monitor_profiles" ADD COLUMN IF NOT EXISTS "reviewOutcomes" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "decision_monitor_profiles" ADD COLUMN IF NOT EXISTS "reviewCapacity" INTEGER;
