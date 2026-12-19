-- SLA 巡检加速：活跃且已挂 SLA 的工单专用局部索引
--
-- 现状：sla-check worker 每分钟跨全租户扫 Ticket，过滤条件是
--   slaRuleId IS NOT NULL AND isDeleted = false AND status NOT IN ('CLOSED','RESOLVED')
-- 随着历史工单（多为 CLOSED/RESOLVED，且大量无 SLA）堆积，seq scan 越来越慢。
--
-- 方案：建局部（partial）索引，只收录满足巡检过滤条件的行——
-- 通常只占全表极小比例。巡检的游标分批查询直接走这个小索引，
-- 与历史工单总量解耦。索引键用 id，匹配 worker 的 ORDER BY id / cursor 分页。
--
-- 注：局部索引无法用 Prisma schema 表达（同全文 pg_trgm 索引），故以原生 SQL 迁移维护。

CREATE INDEX IF NOT EXISTS "Ticket_active_sla_check_idx"
  ON "Ticket" ("id")
  WHERE "slaRuleId" IS NOT NULL
    AND "isDeleted" = false
    AND "status" NOT IN ('CLOSED', 'RESOLVED');
