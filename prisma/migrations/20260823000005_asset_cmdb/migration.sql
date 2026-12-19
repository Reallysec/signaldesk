-- CMDB / 资产关联（5-1）。
--
-- 全程 IF NOT EXISTS / IF EXISTS：这个 dev 库被 db:push 过，可能已存在漂移出来的对象。

-- 1) 删掉 Asset 上三个只增不减的死列。
--
-- why：与 0-3 删掉的 User.currentWip、2-3 删掉的 UserGroup.memberIds 同源问题。
-- 这三列更糟 —— 全库没有任何一处写过它们（Asset 表整体零 Prisma 调用），
-- 一旦界面开始展示就是恒 0 的假数据：「该资产 0 个未结工单」永远成立，
-- 越是出事的资产看起来越干净。
-- 在办工单数改由 Ticket.assetIds 实算，关联告警数按 IOC 实时匹配。
-- vulnerabilityCount 直接删净：本系统没有漏洞表，它连事实源都没有，
-- 留着只会诱导下一个人去「修」一个不存在的统计。
ALTER TABLE "Asset" DROP COLUMN IF EXISTS "vulnerabilityCount";
ALTER TABLE "Asset" DROP COLUMN IF EXISTS "openTicketCount";
ALTER TABLE "Asset" DROP COLUMN IF EXISTS "alertCount";

-- 2) 工单 → 受影响资产。
-- 数组列而不是关联表：与同模型的 relatedAlertIds / tags 一套做法，正反查都靠 GIN 索引。
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "assetIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- 3) 索引。
-- 数组列用 GIN：B-tree 对 @> / && 这类数组操作符无效，建了也不会被选中。
-- 名字必须与 Prisma 按 @@index 推导出的一致，否则 migrate 每次都报 drift。
CREATE INDEX IF NOT EXISTS "Ticket_assetIds_idx"
  ON "Ticket" USING GIN ("assetIds");

CREATE INDEX IF NOT EXISTS "Asset_ipAddresses_idx"
  ON "Asset" USING GIN ("ipAddresses");

CREATE INDEX IF NOT EXISTS "Asset_tenantId_fqdn_idx"
  ON "Asset" ("tenantId", "fqdn");

