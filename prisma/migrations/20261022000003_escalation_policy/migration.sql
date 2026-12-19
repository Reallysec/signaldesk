-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 升级策略：TicketEscalation 扩字段记录策略触发的每一次升级（同一级只触发一次）。

-- AlterTable：tenantId 先可空加列，按 Ticket 回填后再收紧为 NOT NULL
ALTER TABLE "TicketEscalation" ADD COLUMN     "tenantId" TEXT,
ADD COLUMN     "slaRuleId" TEXT,
ADD COLUMN     "policyStepId" TEXT,
ADD COLUMN     "trigger" JSONB,
ADD COLUMN     "actions" JSONB,
ADD COLUMN     "fromGroup" TEXT,
ADD COLUMN     "toGroup" TEXT,
ADD COLUMN     "fallbackReason" TEXT;

UPDATE "TicketEscalation" e SET "tenantId" = t."tenantId" FROM "Ticket" t WHERE t."id" = e."ticketId";

ALTER TABLE "TicketEscalation" ALTER COLUMN "tenantId" SET NOT NULL;

-- CreateIndex：幂等键。手动 / 违约升级的 slaRuleId、policyStepId 为 NULL，PG 默认 NULL 互不相等，不受约束
CREATE UNIQUE INDEX "TicketEscalation_ticketId_slaRuleId_policyStepId_key" ON "TicketEscalation"("ticketId", "slaRuleId", "policyStepId");

-- CreateIndex
CREATE INDEX "TicketEscalation_tenantId_createdAt_idx" ON "TicketEscalation"("tenantId", "createdAt" DESC);

-- Ticket_tenantId_slaRuleId_status_idx（升级策略巡检按 租户 + SLA 规则 + 状态 扫未结单）不在这里建：
-- 普通 CREATE INDEX 对 Ticket 持 SHARE 锁到建完，期间工单写入全部阻塞。拆到 20261023000007 CONCURRENTLY 建。
