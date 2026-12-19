-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- AlterTable
ALTER TABLE "ResponseAction" ADD COLUMN     "priorRejection" JSONB,
ADD COLUMN     "sharedWithId" TEXT,
ADD COLUMN     "targetKey" TEXT;

-- CreateIndex
CREATE INDEX "ResponseAction_tenantId_actionKey_targetKey_idx" ON "ResponseAction"("tenantId", "actionKey", "targetKey");

-- CreateIndex
CREATE INDEX "ResponseAction_tenantId_sharedWithId_idx" ON "ResponseAction"("tenantId", "sharedWithId");
