-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- Telegram「指定话题」模式（services/soc/telegram/notifier.ts）：根消息所在的公用话题 id。
-- 可空、不带默认值，PG 11+ 是纯元数据变更，不重写表；存量行为空 = 原有两种模式，行为不变
ALTER TABLE "ChatThread" ADD COLUMN "sharedThreadId" TEXT;
