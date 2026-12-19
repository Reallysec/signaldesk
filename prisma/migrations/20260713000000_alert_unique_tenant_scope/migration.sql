-- 多租户隔离修复:Alert.externalAlertId 的唯一性纳入 tenantId。
-- 原 @@unique([externalAlertId, sourcePlatform]) 跨租户 —— 两个租户从同一 SIEM 平台
-- 收到相同 externalAlertId 会互相冲突(合法告警被唯一约束拒),甚至串租户。
DROP INDEX "Alert_externalAlertId_sourcePlatform_key";

CREATE UNIQUE INDEX "Alert_tenantId_externalAlertId_sourcePlatform_key"
  ON "Alert"("tenantId", "externalAlertId", "sourcePlatform");
