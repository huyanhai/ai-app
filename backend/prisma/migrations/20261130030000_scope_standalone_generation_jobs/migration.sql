-- Old jobs have no reliable origin; preserve them outside the standalone workspace.
ALTER TABLE "GenerationJob" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'legacy';

CREATE INDEX "GenerationJob_source_createdAt_idx" ON "GenerationJob"("source", "createdAt");
