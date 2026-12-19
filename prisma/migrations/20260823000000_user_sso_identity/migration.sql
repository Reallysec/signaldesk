-- 给 User 加 SSO 身份锚点。
--
-- why：此前 SSO 登录只按邮箱认人。邮箱是会变的（改名、换域、合并子公司），
-- 一变就多一个重复账号；反过来，也没办法把「目录里已被停用」这类判断限制在
-- 目录管的那批账号上 —— 分不清哪个账号是 LDAP 建的，同步任务就不敢停用任何人。
--
-- ssoSubject 存身份源里的稳定标识：LDAP = entryDN，OIDC = sub，
-- 飞书/企微 = union_id / userid。本地账号三列全为 NULL。
--
-- 唯一约束里带 NULL 的行在 Postgres 里不参与去重，所以本地账号不受影响。
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ssoProvider" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ssoSubject" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ssoConfigId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ssoSyncedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "User_ssoProvider_ssoConfigId_idx"
  ON "User"("ssoProvider", "ssoConfigId");

CREATE UNIQUE INDEX IF NOT EXISTS "User_tenantId_ssoProvider_ssoSubject_key"
  ON "User"("tenantId", "ssoProvider", "ssoSubject");
