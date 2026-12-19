-- Ticket.resolvedAt —— 「每日处理量」的事实源。
--
-- why 这一列而不是扫 TicketTimeline：TicketTimeline 没有 tenantId、也没有
-- (action, createdAt) 索引，按 action='STATUS_CHANGED' 反查必须回连 Ticket 做租户
-- 隔离，并随时间线只增不删地全表扫 —— 负载看板每刷新一次就付一次这个代价。
-- why 不复用 updatedAt：任何后续编辑（补注释、改标签）都会刷新它，日粒度直接漂。
--
-- 注意这不是「只增不减的计数列」（0-3 删掉的 currentWip 那类）：它是一个事件时刻，
-- 由状态机进入终态时写一次，没有需要回滚的累加语义。
--
-- 全程 IF NOT EXISTS：这个 dev 库被 db:push 过，可能已经存在漂移出来的对象。
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "resolvedAt" TIMESTAMP(3);

-- 回填：历史工单没有结案时刻可考，updatedAt 是唯一可得的近似值。
-- 只回填已经处在终态且尚未填过的行；写死 WHERE "resolvedAt" IS NULL 让迁移可重跑。
UPDATE "Ticket"
SET "resolvedAt" = "updatedAt"
WHERE "status" IN ('RESOLVED', 'CLOSED') AND "resolvedAt" IS NULL;

CREATE INDEX IF NOT EXISTS "Ticket_tenantId_assigneeId_resolvedAt_idx"
  ON "Ticket" ("tenantId", "assigneeId", "resolvedAt");
