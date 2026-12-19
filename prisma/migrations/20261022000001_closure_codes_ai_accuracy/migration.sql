-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- CreateEnum
CREATE TYPE "ClosureCode" AS ENUM ('TRUE_POSITIVE', 'BENIGN_TRUE_POSITIVE', 'FALSE_POSITIVE', 'DUPLICATE', 'OPS_RESOLVED', 'NO_ACTION_NEEDED', 'AUTO_RECOVERED', 'AUTO_CLOSED');

-- CreateEnum
CREATE TYPE "InvestigationReview" AS ENUM ('CORRECT', 'PARTIAL', 'WRONG');

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "closureCode" "ClosureCode",
ADD COLUMN     "closureNote" TEXT;

-- AlterTable
ALTER TABLE "AiInvestigation" ADD COLUMN     "humanVerdict" "ClosureCode",
ADD COLUMN     "humanVerdictAt" TIMESTAMP(3),
ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "reviewResult" "InvestigationReview",
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "reviewedByName" TEXT;

-- Ticket_tenantId_resolvedAt_idx 不在这里建：ADD COLUMN 的 ACCESS EXCLUSIVE 会持有到索引建完，
-- 拆到 20261023000006 单独 CONCURRENTLY 建。

-- CreateIndex
CREATE INDEX "AiInvestigation_tenantId_humanVerdictAt_idx" ON "AiInvestigation"("tenantId", "humanVerdictAt");

