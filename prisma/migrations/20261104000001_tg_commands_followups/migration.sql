-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 1.2.2 Telegram 群命令与 AI 追问（services/soc/telegram/commands.ts、services/open-comments.ts）。
-- 只新建四张空表，不改已有表的列；唯一要碰已有表的是 TicketFollowup → Ticket 的外键：
-- 加外键对 Ticket 取 SHARE ROW EXCLUSIVE（挡写不挡读），新表为空，校验瞬间完成，受上面的 lock_timeout 约束。

CREATE TYPE "TicketFollowupStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- 群消息去重：同一条 Telegram 消息（chat_id + message_id）只处理一次
CREATE TABLE "ChatInboundMessage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channelType" "ChannelType" NOT NULL,
    "chatId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatInboundMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ChatInboundMessage_channelType_chatId_messageId_key" ON "ChatInboundMessage"("channelType", "chatId", "messageId");
CREATE INDEX "ChatInboundMessage_createdAt_idx" ON "ChatInboundMessage"("createdAt");

-- bot 在工单话题里发出的消息 → 工单：回复其中任何一条都能定位到工单（保留 90 天）
CREATE TABLE "ChatBotMessage" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatBotMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ChatBotMessage_chatId_messageId_key" ON "ChatBotMessage"("chatId", "messageId");
CREATE INDEX "ChatBotMessage_createdAt_idx" ON "ChatBotMessage"("createdAt");

-- /ask 发起的 AI 追问
CREATE TABLE "TicketFollowup" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "requesterName" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "status" "TicketFollowupStatus" NOT NULL DEFAULT 'PENDING',
    "commentId" TEXT,
    "failReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketFollowup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TicketFollowup_tenantId_updatedAt_id_idx" ON "TicketFollowup"("tenantId", "updatedAt", "id");

ALTER TABLE "TicketFollowup" ADD CONSTRAINT "TicketFollowup_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 开放写评论接口的幂等记录
CREATE TABLE "OpenCommentRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "apiKeyId" TEXT NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "followupId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OpenCommentRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OpenCommentRequest_apiKeyId_dedupKey_key" ON "OpenCommentRequest"("apiKeyId", "dedupKey");
CREATE INDEX "OpenCommentRequest_createdAt_idx" ON "OpenCommentRequest"("createdAt");
