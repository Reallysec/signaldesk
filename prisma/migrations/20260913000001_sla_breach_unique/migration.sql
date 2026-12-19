-- SlaBreach (ticketId, breachedNode) 唯一约束：巡检 worker 与状态接口互相覆盖 slaStatus.breachedNodes 时
-- 不能再产生第二条同节点的违约记录。上线前若存量有重复，按 createdAt 保留最早一条再跑本迁移。
CREATE UNIQUE INDEX "SlaBreach_ticketId_breachedNode_key" ON "SlaBreach"("ticketId", "breachedNode");
