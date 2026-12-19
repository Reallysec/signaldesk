-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- CreateEnum
CREATE TYPE "IntegrationKind" AS ENUM ('AWS', 'SPLUNK');

-- CreateEnum
CREATE TYPE "InvestigationStatus" AS ENUM ('RUNNING', 'DONE', 'BUDGET_EXHAUSTED', 'FAILED');

-- CreateEnum
CREATE TYPE "InvestigationVerdict" AS ENUM ('TRUE_POSITIVE', 'FALSE_POSITIVE', 'UNDETERMINED');

-- CreateEnum
CREATE TYPE "ActionLevel" AS ENUM ('A', 'B', 'C', 'D');

-- CreateEnum
CREATE TYPE "ActionStatus" AS ENUM ('PROPOSED', 'SHADOW', 'BLOCKED', 'PENDING_APPROVAL', 'REJECTED', 'EXPIRED', 'EXECUTING', 'EXECUTED', 'FAILED', 'ROLLING_BACK', 'ROLLED_BACK', 'ROLLBACK_FAILED');

-- AlterEnum
ALTER TYPE "ChannelType" ADD VALUE 'TELEGRAM';

-- CreateTable
CREATE TABLE "ChatThread" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "externalChatId" TEXT NOT NULL,
    "externalThreadId" TEXT,
    "rootMessageId" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatIdentity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channelType" "ChannelType" NOT NULL,
    "externalUserId" TEXT NOT NULL,
    "externalName" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationConnector" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "IntegrationKind" NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL DEFAULT '{}',
    "secret" TEXT,
    "lastTestedAt" TIMESTAMP(3),
    "lastTestResult" BOOLEAN,
    "lastTestError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationConnector_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiInvestigation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "status" "InvestigationStatus" NOT NULL DEFAULT 'RUNNING',
    "verdict" "InvestigationVerdict",
    "confidence" DOUBLE PRECISION,
    "summary" TEXT,
    "report" JSONB NOT NULL DEFAULT '{}',
    "toolCalls" INTEGER NOT NULL DEFAULT 0,
    "tokensUsed" INTEGER NOT NULL DEFAULT 0,
    "shadow" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AiInvestigation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResponseAction" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "investigationId" TEXT,
    "actionKey" TEXT NOT NULL,
    "level" "ActionLevel" NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "targetLabel" TEXT NOT NULL,
    "status" "ActionStatus" NOT NULL DEFAULT 'PROPOSED',
    "decisionCode" TEXT,
    "decisionReason" TEXT,
    "requiredApprovals" INTEGER NOT NULL DEFAULT 0,
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "approvalDeadline" TIMESTAMP(3),
    "beforeState" JSONB,
    "result" JSONB,
    "error" TEXT,
    "requestedBy" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3),
    "rollbackAt" TIMESTAMP(3),
    "rolledBackAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResponseAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChatThread_tenantId_ticketId_idx" ON "ChatThread"("tenantId", "ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatThread_channelId_ticketId_key" ON "ChatThread"("channelId", "ticketId");

-- CreateIndex
CREATE INDEX "ChatIdentity_userId_idx" ON "ChatIdentity"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatIdentity_tenantId_channelType_externalUserId_key" ON "ChatIdentity"("tenantId", "channelType", "externalUserId");

-- CreateIndex
CREATE INDEX "IntegrationConnector_tenantId_kind_idx" ON "IntegrationConnector"("tenantId", "kind");

-- CreateIndex
CREATE INDEX "AiInvestigation_tenantId_ticketId_idx" ON "AiInvestigation"("tenantId", "ticketId");

-- CreateIndex
CREATE INDEX "AiInvestigation_tenantId_startedAt_idx" ON "AiInvestigation"("tenantId", "startedAt");

-- CreateIndex
CREATE INDEX "ResponseAction_tenantId_ticketId_idx" ON "ResponseAction"("tenantId", "ticketId");

-- CreateIndex
CREATE INDEX "ResponseAction_tenantId_status_idx" ON "ResponseAction"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ResponseAction_tenantId_actionKey_executedAt_idx" ON "ResponseAction"("tenantId", "actionKey", "executedAt");

