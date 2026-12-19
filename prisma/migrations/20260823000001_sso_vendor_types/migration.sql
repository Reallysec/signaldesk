-- 飞书 / 企业微信 两种身份源类型。
--
-- why 不复用 OAUTH2 + 一个 vendor 判别字段：两家的授权页、取 token、取用户信息
-- 三步的报文全都不一样（企微还要先拿企业 access_token 再换 userid），
-- 混在一个类型里会让配置校验、连通性测试、排错日志全都要先分支一次。
--
-- ALTER TYPE ... ADD VALUE 不能在事务里跑，Prisma 的迁移执行器对单条 DDL
-- 是逐条执行的，这里保持每条独立。
ALTER TYPE "SSOProviderType" ADD VALUE IF NOT EXISTS 'FEISHU';
ALTER TYPE "SSOProviderType" ADD VALUE IF NOT EXISTS 'WECOM';
