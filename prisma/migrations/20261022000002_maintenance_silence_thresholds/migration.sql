-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 维护窗口 / 静默规则 / 建单阈值（告警入库但不建单的几种原因）。
-- 建单阈值与「全部恢复则自动解决工单」的开关存在 Tenant.settings.alertPolicy（JSON），不加列。
-- Alert 新增列都可空或带常量默认值：PG 11+ 加列不重写表，大表上也是瞬时完成。
-- Alert 上的两个索引不在这里建：同一事务里 ADD COLUMN 拿的 ACCESS EXCLUSIVE 会一直持有到索引建完
-- （200 万行实测 2.4–5 秒，随表大小线性增长）。拆到 20261023000004 / 000005，各自一个文件 CONCURRENTLY 建。
-- 不回填 tags：Splunk / ELK 告警「默认安全、显式声明 sd_class:ops 才算运维」（alert-policy.ts isSecurityAlert），
-- 升级前入库的存量告警没有这个标签，自然按安全告警处理，避免大表 UPDATE。


-- AlterTable
ALTER TABLE "Alert" ADD COLUMN     "ingestKeyId" TEXT,
ADD COLUMN     "recentOccurrences" TIMESTAMP(3)[] DEFAULT ARRAY[]::TIMESTAMP(3)[],
ADD COLUMN     "suppressReason" TEXT,
ADD COLUMN     "suppressRuleId" TEXT,
ADD COLUMN     "suppressRuleName" TEXT,
ADD COLUMN     "suppressedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MaintenanceWindow" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "matcher" JSONB NOT NULL DEFAULT '{}',
    "includeSecurity" BOOLEAN NOT NULL DEFAULT false,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "recurrence" JSONB,
    "timezone" TEXT NOT NULL,
    "summaryCursor" TIMESTAMP(3),
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MaintenanceWindow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertSilence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "matcher" JSONB NOT NULL DEFAULT '{}',
    "includeSecurity" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "sourceAlertId" TEXT,
    "summaryCursor" TIMESTAMP(3),
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "expiredById" TEXT,
    "expiredByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AlertSilence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MaintenanceWindow_tenantId_enabled_idx" ON "MaintenanceWindow"("tenantId", "enabled");

-- CreateIndex
CREATE INDEX "MaintenanceWindow_endsAt_idx" ON "MaintenanceWindow"("endsAt");

-- CreateIndex
CREATE INDEX "AlertSilence_tenantId_endsAt_idx" ON "AlertSilence"("tenantId", "endsAt");

-- CreateIndex
CREATE INDEX "AlertSilence_summaryCursor_endsAt_idx" ON "AlertSilence"("summaryCursor", "endsAt");
