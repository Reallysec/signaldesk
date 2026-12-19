-- 只能有这一条语句：CONCURRENTLY 不能在事务里跑，prisma 把单语句文件原样发送、不包事务。
-- ChatThread 自 1.2.0 起就有，各安装的数据量不明，建索引不能锁表；群里回复卡片定位工单（locateTicketThread）用它
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ChatThread_channelId_externalChatId_externalThreadId_idx" ON "ChatThread"("channelId", "externalChatId", "externalThreadId");
