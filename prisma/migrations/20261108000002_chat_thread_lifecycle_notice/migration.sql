-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 客户群（role=notify）的工单生命周期通知只发一次：处理中一条、闭环一条（重开后可再闭环一次）。
-- 用条件更新占位（services/soc/telegram/notifier.ts postLifecycle），多实例并发也只有一个发得出去。
-- 可空列与带常量默认值的列，PG 11+ 都是纯元数据变更，不重写表；存量行两个时间列为空（按「还没发过」处理）
ALTER TABLE "ChatThread" ADD COLUMN "notifiedInProgressAt" TIMESTAMP(3);
ALTER TABLE "ChatThread" ADD COLUMN "notifiedClosedAt" TIMESTAMP(3);
-- 静默结案（开放接口 notify=false）占闭环位时记 true：客户没见过闭环，之后重开不发「重新处理中」
ALTER TABLE "ChatThread" ADD COLUMN "notifiedClosedSilent" BOOLEAN NOT NULL DEFAULT false;

-- 可原地编辑的工单卡片（飞书样式，状态变化时 editMessageText）的 message_id。存量行为空：
-- 1.2.3 之前发出的旧卡片不回头改，下次状态变化时发一张新卡并记下来
ALTER TABLE "ChatThread" ADD COLUMN "cardMessageId" TEXT;

-- 结案说明的来源（open_api / ai / system / user）：客户群闭环通知据此决定要不要清洗，按说明本身的来源判断，
-- 不按本次流转的操作人；沿用旧说明时沿用旧来源。存量行为空，进客户群前一律按机器写的清洗
ALTER TABLE "Ticket" ADD COLUMN "closureNoteSource" TEXT;
