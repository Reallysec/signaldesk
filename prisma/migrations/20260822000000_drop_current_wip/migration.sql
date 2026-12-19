-- 删除只增不减的 currentWip 列。
--
-- why：该列只在自动分派时 +1，工单解决/关闭/改派/取消分派都不回滚。累积后
-- 会把所有分析师判成「已满」，开了 respectMaxWip 的规则会静默停止派单。
-- 在手量改由 Ticket 表实时 groupBy 统计（services/assignment.ts），
-- API 响应里的 currentWip 由那里派生，字段形状不变。
--
-- 索引里带 currentWip 的部分一并去掉：过滤条件已经不再用它。
DROP INDEX IF EXISTS "User_tenantId_availableForAssignment_currentWip_idx";
CREATE INDEX IF NOT EXISTS "User_tenantId_availableForAssignment_idx"
  ON "User"("tenantId", "availableForAssignment");

ALTER TABLE "User" DROP COLUMN IF EXISTS "currentWip";
ALTER TABLE "UserGroup" DROP COLUMN IF EXISTS "currentWip";
