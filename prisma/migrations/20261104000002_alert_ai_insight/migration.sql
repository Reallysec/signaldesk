-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 告警报文顶层 ai 字段的规整版本（services/alert-ai.ts），Telegram 工单卡片显示 AI 结论用。
-- 可空、不带默认值，PG 11+ 是纯元数据变更，不重写表；存量告警为空 = 没有 AI 结论，卡片不显示那几行
ALTER TABLE "Alert" ADD COLUMN "aiInsight" JSONB;
