-- 只能有这一条语句：CONCURRENTLY 不能在事务里跑，prisma 把单语句文件原样发送、不包事务。
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Ticket_tenantId_slaRuleId_status_idx" ON "Ticket"("tenantId", "slaRuleId", "status");
