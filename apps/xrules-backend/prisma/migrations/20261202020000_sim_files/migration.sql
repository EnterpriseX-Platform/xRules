-- Files uploaded as a simulation source (CSV or Parquet): kept as bytes, read in pages while a run streams them.
CREATE TABLE IF NOT EXISTS "sim_files" (
  "id" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "format" TEXT NOT NULL,
  "bytes" BYTEA NOT NULL DEFAULT ''::bytea,
  "rows" INTEGER NOT NULL DEFAULT 0,
  "columns" JSONB,
  "status" TEXT NOT NULL DEFAULT 'UPLOADING',
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sim_files_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "sim_files_projectId_createdAt_idx" ON "sim_files"("projectId", "createdAt");
