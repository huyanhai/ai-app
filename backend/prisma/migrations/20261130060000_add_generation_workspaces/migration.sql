CREATE TABLE "GenerationWorkspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

ALTER TABLE "GenerationJob" ADD COLUMN "workspaceId" TEXT
    REFERENCES "GenerationWorkspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Preserve earlier standalone results as individual conversations.
INSERT INTO "GenerationWorkspace" ("id", "title", "createdAt", "updatedAt")
SELECT "id", COALESCE(NULLIF(SUBSTR(TRIM("prompt"), 1, 40), ''), '未命名对话'), "createdAt", "updatedAt"
FROM "GenerationJob" WHERE "source" = 'standalone';

UPDATE "GenerationJob" SET "workspaceId" = "id" WHERE "source" = 'standalone';

CREATE INDEX "GenerationWorkspace_updatedAt_idx" ON "GenerationWorkspace"("updatedAt");
CREATE INDEX "GenerationJob_workspaceId_createdAt_idx" ON "GenerationJob"("workspaceId", "createdAt");
