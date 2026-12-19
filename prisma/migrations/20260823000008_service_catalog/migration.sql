-- 服务目录（5-5）。
--
-- 复用 TicketTemplate 而不是新建 ServiceCatalogItem：一个目录项就是「一种可提交的
-- 工单类型」，与模板是同一个东西 —— 模板已经带了 defaultValues / customFields，
-- 正是目录项需要的全部内容。另起一张表会立刻产生「谁是真源」的问题。
--
-- catalogVisible 默认 false：加完这一列时所有租户的门户目录都是空的，
-- 由运营显式挑选要对客户露出的模板，而不是把内部模板一次性全曝光给客户。
ALTER TABLE "TicketTemplate" ADD COLUMN IF NOT EXISTS "catalogVisible" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TicketTemplate" ADD COLUMN IF NOT EXISTS "catalogOrder" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TicketTemplate" ADD COLUMN IF NOT EXISTS "icon" TEXT;

CREATE INDEX IF NOT EXISTS "TicketTemplate_tenantId_catalogVisible_catalogOrder_idx"
  ON "TicketTemplate" ("tenantId", "catalogVisible", "catalogOrder");
