-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 1.2.3 开放接口改工单状态（services/open-status.ts）复用写评论的幂等表 OpenCommentRequest。
-- 两种请求靠 dedupKey 前缀分开（status: 开头的是改状态），唯一索引不动；这里只补重放要原样返回的两项。
-- 两列都可空、不带默认值，PG 11+ 是纯元数据变更，不重写表；存量行（写评论）两列为空
ALTER TABLE "OpenCommentRequest" ADD COLUMN "toStatus" TEXT;
ALTER TABLE "OpenCommentRequest" ADD COLUMN "closureCode" TEXT;
