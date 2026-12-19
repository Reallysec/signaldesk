-- 告警 IOC 的 GIN 索引（5-1）。
--
-- 「按资产查关联告警」拿资产的 IP / 主机名去撞 Alert 的这三列，用的是数组重叠
-- 操作符（&&）。B-tree 对 && 无效，不建 GIN 的话这条路径就是全表扫。
--
-- 单独一个迁移而不是并进 20260823000005：那个迁移已经 applied，改它的内容会让
-- checksum 对不上，其他环境 migrate deploy 直接报 migration modified。
CREATE INDEX IF NOT EXISTS "Alert_sourceIps_idx" ON "Alert" USING GIN ("sourceIps");
CREATE INDEX IF NOT EXISTS "Alert_destIps_idx"   ON "Alert" USING GIN ("destIps");
CREATE INDEX IF NOT EXISTS "Alert_hostnames_idx" ON "Alert" USING GIN ("hostnames");
