-- 问题管理与变更管理（5-4，ITIL Problem / Change）。
--
-- 全程 IF NOT EXISTS / DO $$：这个 dev 库被 db:push 过。
-- 枚举一次定对 —— ALTER TYPE ... ADD VALUE 加的值 Postgres 删不掉。

DO $$ BEGIN
  CREATE TYPE "ProblemStatus" AS ENUM ('NEW', 'INVESTIGATING', 'KNOWN_ERROR', 'RESOLVED', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ChangeType" AS ENUM ('STANDARD', 'NORMAL', 'EMERGENCY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ChangeStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED',
    'IN_PROGRESS', 'COMPLETED', 'FAILED', 'ROLLED_BACK', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ChangeRisk" AS ENUM ('LOW', 'MEDIUM', 'HIGH');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "Problem" (
  "id"            TEXT NOT NULL,
  "tenantId"      TEXT NOT NULL,
  "problemNumber" TEXT NOT NULL,
  "title"         TEXT NOT NULL,
  "description"   TEXT NOT NULL,
  "status"        "ProblemStatus" NOT NULL DEFAULT 'NEW',
  "priority"      "TicketPriority" NOT NULL DEFAULT 'P3',
  "rootCause"     TEXT,
  "workaround"    TEXT,
  "assigneeId"    TEXT,
  "assigneeName"  TEXT,
  "ticketIds"     TEXT[] DEFAULT ARRAY[]::TEXT[],
  "assetIds"      TEXT[] DEFAULT ARRAY[]::TEXT[],
  "createdById"   TEXT,
  "createdByName" TEXT,
  "resolvedAt"    TIMESTAMP(3),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Problem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ChangeRequest" (
  "id"                 TEXT NOT NULL,
  "tenantId"           TEXT NOT NULL,
  "changeNumber"       TEXT NOT NULL,
  "title"              TEXT NOT NULL,
  "description"        TEXT NOT NULL,
  "type"               "ChangeType" NOT NULL DEFAULT 'NORMAL',
  "status"             "ChangeStatus" NOT NULL DEFAULT 'DRAFT',
  "risk"               "ChangeRisk" NOT NULL DEFAULT 'MEDIUM',
  "implementationPlan" TEXT,
  "rollbackPlan"       TEXT,
  "plannedStart"       TIMESTAMP(3),
  "plannedEnd"         TIMESTAMP(3),
  "actualStart"        TIMESTAMP(3),
  "actualEnd"          TIMESTAMP(3),
  "approvalId"         TEXT,
  "problemId"          TEXT,
  "ticketIds"          TEXT[] DEFAULT ARRAY[]::TEXT[],
  "assetIds"           TEXT[] DEFAULT ARRAY[]::TEXT[],
  "assigneeId"         TEXT,
  "assigneeName"       TEXT,
  "createdById"        TEXT,
  "createdByName"      TEXT,
  "outcome"            TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ChangeRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Problem_tenantId_problemNumber_key" ON "Problem" ("tenantId", "problemNumber");
CREATE INDEX IF NOT EXISTS "Problem_tenantId_status_idx" ON "Problem" ("tenantId", "status");
CREATE INDEX IF NOT EXISTS "Problem_tenantId_priority_idx" ON "Problem" ("tenantId", "priority");
CREATE INDEX IF NOT EXISTS "Problem_tenantId_assigneeId_idx" ON "Problem" ("tenantId", "assigneeId");
-- 「这张工单归到哪个问题下」要走数组重叠，B-tree 对 && 无效
CREATE INDEX IF NOT EXISTS "Problem_ticketIds_idx" ON "Problem" USING GIN ("ticketIds");

CREATE UNIQUE INDEX IF NOT EXISTS "ChangeRequest_tenantId_changeNumber_key" ON "ChangeRequest" ("tenantId", "changeNumber");
CREATE INDEX IF NOT EXISTS "ChangeRequest_tenantId_status_idx" ON "ChangeRequest" ("tenantId", "status");
CREATE INDEX IF NOT EXISTS "ChangeRequest_tenantId_plannedStart_idx" ON "ChangeRequest" ("tenantId", "plannedStart");
CREATE INDEX IF NOT EXISTS "ChangeRequest_tenantId_problemId_idx" ON "ChangeRequest" ("tenantId", "problemId");
CREATE INDEX IF NOT EXISTS "ChangeRequest_assetIds_idx" ON "ChangeRequest" USING GIN ("assetIds");

DO $$ BEGIN
  ALTER TABLE "Problem" ADD CONSTRAINT "Problem_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 变更挂到问题下是可选的：问题被删时变更不该跟着消失（它可能已经执行过了），
-- 所以 SET NULL 而不是 CASCADE
DO $$ BEGIN
  ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_problemId_fkey"
    FOREIGN KEY ("problemId") REFERENCES "Problem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
