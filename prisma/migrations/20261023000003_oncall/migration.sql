-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 值班排班、呼叫与交接班（docs/design-oncall.md）。只新建表与枚举，不碰存量表。
-- 层配置按生效时刻版本化放在 versions（Json），呼叫配置放 paging（Json），结构在 server/services/oncall/rotation.ts 用 Zod 校验。
-- 三条部分唯一索引写在文件末尾（Prisma schema 表达不了 WHERE 条件）。

-- CreateEnum
CREATE TYPE "OnCallPageStatus" AS ENUM ('OPEN', 'ACKED', 'RESOLVED', 'EXHAUSTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OnCallHandoverStatus" AS ENUM ('OPEN', 'SUBMITTED', 'ACCEPTED');

-- CreateTable
CREATE TABLE "OnCallSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "timezone" TEXT NOT NULL,
    "groupName" TEXT,
    "isDutyManager" BOOLEAN NOT NULL DEFAULT false,
    "versions" JSONB NOT NULL DEFAULT '[]',
    "paging" JSONB NOT NULL DEFAULT '{}',
    "handoverEnabled" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdByName" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnCallSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnCallOverride" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "layerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnCallOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnCallPage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "ticketId" TEXT,
    "scheduleId" TEXT,
    "source" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "priority" TEXT,
    "status" "OnCallPageStatus" NOT NULL DEFAULT 'OPEN',
    "stage" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "nextActionAt" TIMESTAMP(3),
    "targetUserId" TEXT,
    "targetUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enqueuedSeq" INTEGER NOT NULL DEFAULT 0,
    "notifiedSeq" INTEGER NOT NULL DEFAULT 0,
    "ackedAt" TIMESTAMP(3),
    "ackedById" TEXT,
    "ackedByName" TEXT,
    "ackVia" TEXT,
    "mttaSeconds" INTEGER,
    "history" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnCallPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnCallHandover" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "layerId" TEXT NOT NULL,
    "shiftStart" TIMESTAMP(3) NOT NULL,
    "shiftEnd" TIMESTAMP(3) NOT NULL,
    "fromUserId" TEXT,
    "fromUserName" TEXT,
    "toUserId" TEXT,
    "toUserName" TEXT,
    "status" "OnCallHandoverStatus" NOT NULL DEFAULT 'OPEN',
    "snapshot" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT,
    "aiSummary" TEXT,
    "aiSummaryAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "submittedById" TEXT,
    "submittedByName" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "acceptedById" TEXT,
    "acceptedByName" TEXT,
    "acceptNote" TEXT,
    "backfilled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OnCallHandover_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OnCallSchedule_tenantId_isDeleted_isActive_idx" ON "OnCallSchedule"("tenantId", "isDeleted", "isActive");

-- CreateIndex
CREATE INDEX "OnCallOverride_tenantId_scheduleId_endsAt_idx" ON "OnCallOverride"("tenantId", "scheduleId", "endsAt");

-- CreateIndex
CREATE INDEX "OnCallPage_status_nextActionAt_idx" ON "OnCallPage"("status", "nextActionAt");

-- CreateIndex
CREATE INDEX "OnCallPage_tenantId_status_createdAt_idx" ON "OnCallPage"("tenantId", "status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "OnCallPage_tenantId_ticketId_idx" ON "OnCallPage"("tenantId", "ticketId");

-- CreateIndex
CREATE INDEX "OnCallPage_tenantId_targetUserId_status_idx" ON "OnCallPage"("tenantId", "targetUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "OnCallPage_tenantId_dedupeKey_key" ON "OnCallPage"("tenantId", "dedupeKey");

-- CreateIndex
CREATE INDEX "OnCallHandover_tenantId_createdAt_idx" ON "OnCallHandover"("tenantId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "OnCallHandover_scheduleId_layerId_shiftEnd_key" ON "OnCallHandover"("scheduleId", "layerId", "shiftEnd");

-- 同一张工单最多一条 OPEN 呼叫：新工单呼叫与升级策略 ON_CALL 呼叫撞到同一张单时合并，并发撞索引也按合并处理
CREATE UNIQUE INDEX "OnCallPage_open_ticket_key" ON "OnCallPage"("tenantId", "ticketId") WHERE "status" = 'OPEN' AND "ticketId" IS NOT NULL;

-- 每个租户最多一张启用中的值班主管表：兜底只认一张，两张同时生效时谁是主管说不清
CREATE UNIQUE INDEX "OnCallSchedule_duty_manager_key" ON "OnCallSchedule"("tenantId") WHERE "isDutyManager" AND "isActive" AND NOT "isDeleted";

-- 补投扫描：OPEN 且投递还没入队到当前这一步的呼叫
CREATE INDEX "OnCallPage_pending_delivery_idx" ON "OnCallPage"("updatedAt") WHERE "status" = 'OPEN' AND "enqueuedSeq" < "seq";
