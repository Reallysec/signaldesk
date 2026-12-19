-- 审批流（5-2）。
--
-- 全程 IF NOT EXISTS / DO $$ + EXCEPTION：这个 dev 库被 db:push 过，可能已有漂移对象。
-- 注意 ALTER TYPE ... ADD VALUE 加的枚举值 Postgres 删不掉，所以枚举一次定对。

DO $$ BEGIN
  CREATE TYPE "ApprovalType" AS ENUM ('TICKET_CLOSE', 'PERMISSION_REQUEST', 'CHANGE_AUTHORIZATION');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ApprovalStepStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SKIPPED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 关单是否必须先有通过的审批。默认 false —— 打开前所有租户的关单行为与改动前
-- 逐字相同，不会有人某天早上发现工单突然关不掉了。
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "requireCloseApproval" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "Approval" (
  "id"              TEXT NOT NULL,
  "tenantId"        TEXT NOT NULL,
  "type"            "ApprovalType" NOT NULL,
  "status"          "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "title"           TEXT NOT NULL,
  "reason"          TEXT,
  "resourceType"    TEXT NOT NULL,
  "resourceId"      TEXT NOT NULL,
  "requestedById"   TEXT NOT NULL,
  "requestedByName" TEXT NOT NULL,
  "currentStep"     INTEGER NOT NULL DEFAULT 1,
  "decidedAt"       TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ApprovalStep" (
  "id"            TEXT NOT NULL,
  "approvalId"    TEXT NOT NULL,
  "stepIndex"     INTEGER NOT NULL,
  "approverRole"  TEXT,
  "approverId"    TEXT,
  "approverName"  TEXT,
  "status"        "ApprovalStepStatus" NOT NULL DEFAULT 'PENDING',
  "decidedById"   TEXT,
  "decidedByName" TEXT,
  "comment"       TEXT,
  "decidedAt"     TIMESTAMP(3),
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovalStep_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Approval_tenantId_status_idx" ON "Approval" ("tenantId", "status");
CREATE INDEX IF NOT EXISTS "Approval_tenantId_type_status_idx" ON "Approval" ("tenantId", "type", "status");
-- 「这个对象有没有在跑的审批」—— 关单闸门每次都要问这一句
CREATE INDEX IF NOT EXISTS "Approval_tenantId_resourceType_resourceId_idx"
  ON "Approval" ("tenantId", "resourceType", "resourceId");

-- 同一个审批里步序唯一：没有这条约束，重跑一次配置就能插出两个「第 2 步」，
-- 此后 currentStep 会永远卡在那一步。
CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalStep_approvalId_stepIndex_key"
  ON "ApprovalStep" ("approvalId", "stepIndex");
CREATE INDEX IF NOT EXISTS "ApprovalStep_approvalId_status_idx" ON "ApprovalStep" ("approvalId", "status");
CREATE INDEX IF NOT EXISTS "ApprovalStep_approverId_status_idx" ON "ApprovalStep" ("approverId", "status");

DO $$ BEGIN
  ALTER TABLE "Approval" ADD CONSTRAINT "Approval_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 步骤跟着审批走：删审批就该带走它的步骤，不留孤儿行
DO $$ BEGIN
  ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_approvalId_fkey"
    FOREIGN KEY ("approvalId") REFERENCES "Approval"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
