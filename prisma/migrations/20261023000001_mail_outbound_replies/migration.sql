-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 邮件建单的出站回信（services/mail-reply.ts）：收件箱级开关与回信的 Reply-To 地址。
-- 加列都带常量默认值 / 可空，PG 11+ 是纯元数据变更，不重写表。
--
-- replyEnabled 分两步：先以 false 加列，存量收件箱一律关闭 —— 升级前它们的发信渠道与 Reply-To
-- 没人核对过，默认打开会让分析员升级后写的对外评论直接发到客户邮箱、客户的回复还可能落进没人轮询的信箱；
-- 再把列默认值改成 true，之后新建的收件箱默认开启（新建时管理员就在同一个表单里配 Reply-To）
ALTER TABLE "InboundMailbox" ADD COLUMN "replyEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "InboundMailbox" ALTER COLUMN "replyEnabled" SET DEFAULT true;
ALTER TABLE "InboundMailbox" ADD COLUMN "replyToAddress" TEXT;
-- 可信认证服务器标识（authserv-id）：发件人认证只认这台服务器写的 Authentication-Results
ALTER TABLE "InboundMailbox" ADD COLUMN "trustedAuthservId" TEXT;

-- 建单那封信的全部认证结果：回信前提示发件人可能是伪造
ALTER TABLE "ProcessedInboundMail" ADD COLUMN "authResults" TEXT;

-- 回信按工单查建单那封信（收件人、In-Reply-To）
CREATE INDEX "ProcessedInboundMail_tenantId_ticketId_idx" ON "ProcessedInboundMail"("tenantId", "ticketId");
