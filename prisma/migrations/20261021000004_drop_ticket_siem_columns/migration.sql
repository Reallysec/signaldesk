-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 工单级 SIEM 四列自初版建表起从未被任何代码写入，永远是默认值，会误导 API 使用方
-- （ES 回写成功的已结工单仍返回 siemAlertsClosed=false）。
-- SIEM 回写状态以告警级 Alert.closedInSiem / closedInSiemAt / siemCloseError / siemRefs 为唯一来源，保留不动。
-- 四列上没有索引，直接删列即可。

-- AlterTable
ALTER TABLE "Ticket" DROP COLUMN "siemAlertsClosed",
DROP COLUMN "siemClosedAt",
DROP COLUMN "siemCloseError",
DROP COLUMN "siemCloseRetryCount";
