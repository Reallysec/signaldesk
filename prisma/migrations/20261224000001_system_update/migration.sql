-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），docker/entrypoint.mjs 认出后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 系统更新记录（设置 › 在线更新）。整站一份，不分租户；放数据库而不是 data/，多节点共用同一份，
-- 一位管理员点「知道了」后所有节点都不再提示。只新建表，不动存量数据。
CREATE TABLE "SystemUpdate" (
    "id" TEXT NOT NULL,
    "statusKey" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "fromVersion" TEXT,
    "toVersion" TEXT NOT NULL,
    "runningVersion" TEXT NOT NULL,
    "method" TEXT,
    "operator" TEXT,
    "message" TEXT,
    "notes" JSONB,
    "finishedAt" TIMESTAMP(3) NOT NULL,
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemUpdate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SystemUpdate_statusKey_key" ON "SystemUpdate"("statusKey");
CREATE INDEX "SystemUpdate_createdAt_idx" ON "SystemUpdate"("createdAt" DESC);
