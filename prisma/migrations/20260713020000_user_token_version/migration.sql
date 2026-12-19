-- 会话令牌版本:改密/重置密码时自增,使旧 access/refresh token 立即失效。
-- JWT 内嵌 tokenVersion,中间件校验与此列一致,不一致即拒绝(会话作废)。
ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
