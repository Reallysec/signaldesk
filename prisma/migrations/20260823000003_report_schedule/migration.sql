-- 定时报告订阅表。
--
-- why 单独一张表而不是复用 Report 行：Report 是「一次生成的结果」（起止时间、
-- 指标快照、生成时间），订阅是「重复执行的定义」（cron、收件人、启停）。
-- 塞进一张表就得靠 status/generatedAt 是否为空区分定义与结果，是下一个人踩的坑。
--
-- 全程 IF NOT EXISTS：这个 dev 库被 db:push 过，可能已经存在漂移出来的对象。
CREATE TABLE IF NOT EXISTS "ReportSchedule" (
  "id"             TEXT NOT NULL,
  "tenantId"       TEXT NOT NULL,
  "name"           TEXT NOT NULL,
  "type"           "ReportType" NOT NULL,
  "format"         "ReportFormat" NOT NULL DEFAULT 'CSV',
  "cronExpression" TEXT NOT NULL,
  "timezone"       TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  "recipients"     TEXT[] DEFAULT ARRAY[]::TEXT[],
  "isActive"       BOOLEAN NOT NULL DEFAULT true,
  "lastRunAt"      TIMESTAMP(3),
  "lastReportId"   TEXT,
  "createdById"    TEXT,
  "createdByName"  TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReportSchedule_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ReportSchedule_tenantId_isActive_idx"
  ON "ReportSchedule" ("tenantId", "isActive");

DO $$
BEGIN
  ALTER TABLE "ReportSchedule"
    ADD CONSTRAINT "ReportSchedule_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
