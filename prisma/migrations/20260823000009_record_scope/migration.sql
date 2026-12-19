-- 记录级可见范围（5-3）。
--
-- 默认 'TENANT' —— 加完这一列时所有租户的工单可见范围与改动前**逐字相同**。
-- 需要按组隔离的是「一个平台服务多个互不可见的业务线」那类客户，由他们显式开启；
-- SOC 的日常是协作研判，默认按组切开会直接打断现有工作方式。
--
-- why 用 TEXT 而不是新建枚举：Postgres 的枚举值加了删不掉，而这个字段的取值
-- 还可能随「按客户」「按标签」这类需求变化。校验放在 zod 与
-- services/access-scope.ts 的纯函数里，那两处改起来没有不可逆的一步。
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "ticketVisibility" TEXT NOT NULL DEFAULT 'TENANT';
