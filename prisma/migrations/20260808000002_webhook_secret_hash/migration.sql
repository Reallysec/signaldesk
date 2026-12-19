-- WebhookConfig.secretHash：API Key 认证从「全表扫描 + 逐条 timing-safe 比对」
-- 改为索引等值查询。派生列，不替换 secret（管理员仍需读回明文去配置 SIEM 侧）。

ALTER TABLE "WebhookConfig" ADD COLUMN "secretHash" TEXT;

-- 回填。PostgreSQL 11+ 内置 sha256(bytea)，无需 pgcrypto 扩展。
UPDATE "WebhookConfig"
SET "secretHash" = encode(sha256("secret"::bytea), 'hex')
WHERE "secretHash" IS NULL;

-- 唯一索引：secret 是 32 字节随机值，碰撞不可能；万一历史数据里有重复 secret，
-- 建索引会失败并中止迁移 —— 那是应该被看见的数据问题，不该被静默吞掉。
CREATE UNIQUE INDEX "WebhookConfig_secretHash_key" ON "WebhookConfig"("secretHash");
