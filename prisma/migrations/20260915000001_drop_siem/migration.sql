-- SIEM 查询代理已从产品移除（Splunk 专属，不进通用工单平台）：
-- SiemConfig（连接配置）与 GuardrailConfig（查询护栏）两张表连同 SiemPlatform 枚举一起删。
-- 告警来源 SIEM、Alert.closedInSiem 等字段属于告警接入，不在此列，保留。
DROP TABLE IF EXISTS "SiemConfig";
DROP TABLE IF EXISTS "GuardrailConfig";
DROP TYPE IF EXISTS "SiemPlatform";
